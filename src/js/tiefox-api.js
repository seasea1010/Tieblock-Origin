/*******************************************************************************

    uBlock Origin - a comprehensive, efficient content blocker
    Copyright (C) 2014-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock
*/

// seasea fork: TieFox integration API. A fixed command set exposed over
// external messaging to the TieFox companion extension only (see
// seasea-fork.js for the sender allowlist and request validation).
// Commands: hello, getState, toggleTrustedSite, pauseSite, setPreset,
// updateFilters, getStats. Opening the dashboard/logger needs no API:
// TieFox opens moz-extension://<this id>/dashboard.html directly.

import * as frameManager from './vapi-contexts.js';

import {
    TIEFOX_API_VERSION,
    createTieFoxApiHandler,
    hostnameMatchesPresetEntry,
} from './seasea-fork.js';

import {
    clearSitePause,
    pauseSite as pauseSitePreset,
    setSitePreset,
    sitePresetInfo,
} from './site-presets.js';

import { hostnameFromURI } from './uri-utils.js';
import io from './assets.js';
import µb from './background.js';

/******************************************************************************/

function tabState(tabId, url) {
    const preset = sitePresetInfo(url);
    const pageStore = tabId === undefined
        ? null
        : µb.pageStoreFromTabId(tabId);
    return {
        tabId: tabId ?? null,
        url,
        hostname: preset.hostname,
        // Filtering is on for this site unless it is trusted ("off")
        // or paused; preset.mode carries the full picture.
        filteringEnabled: preset.mode !== 'off' && preset.mode !== 'paused',
        trusted: µb.trustedSites.isTrusted(url),
        preset: {
            mode: preset.mode,
            pauseUntil: preset.pauseUntil,
            eligible: preset.eligible,
        },
        blocked: pageStore
            ? { ...pageStore.counts.blocked }
            : null,
        allowed: pageStore
            ? { ...pageStore.counts.allowed }
            : null,
    };
}

function getState(args) {
    const result = {
        apiVersion: TIEFOX_API_VERSION,
        version: vAPI.app.version,
        // The extension is by definition enabled while this runs;
        // readyToFilter says whether filtering has finished starting.
        enabled: true,
        ready: µb.readyToFilter === true,
        tab: null,
    };
    let url = args.url;
    if ( args.tabId !== undefined ) {
        const topURL = frameManager.getTopURL(args.tabId);
        if ( typeof topURL === 'string' && topURL !== '' ) {
            url = µb.normalizeTabURL(topURL, args.tabId);
        }
    }
    if ( typeof url === 'string' && url !== '' ) {
        result.tab = tabState(args.tabId, url);
    } else if ( args.tabId !== undefined ) {
        result.tab = tabState(args.tabId, 'https://behind-the-scene/');
    }
    return result;
}

// Refresh the toolbar icon of every tab showing the hostname or a
// subdomain of it (the same range a trusted/preset entry covers).
function refreshHostnameTabs(hostname) {
    for ( const [ tabId, pageStore ] of µb.pageStores ) {
        if ( hostnameMatchesPresetEntry(hostname, pageStore.tabHostname) ) {
            µb.updateToolbarIcon(tabId, 0b111);
        }
    }
}

function toggleTrustedSite(args) {
    const { url } = args;
    const target = args.state ?? (µb.trustedSites.isTrusted(url) === false);
    // Same semantics as the popup power button: an explicit toggle
    // ends any running pause for the site.
    clearSitePause(url);
    µb.toggleTrustedStatus(url, '', target);
    refreshHostnameTabs(hostnameFromURI(url));
    return getState({ url });
}

function pauseSite(args) {
    const { url, action } = args;
    if ( action === 'start' && µb.trustedSites.isTrusted(url) ) {
        // Pausing a site which is already off is meaningless; say so
        // instead of silently doing nothing.
        throw {
            code: 'site-trusted',
            message: 'site is already trusted (filtering off)',
        };
    }
    pauseSitePreset(url, action);
    return getState({ url });
}

function setPreset(args) {
    setSitePreset(args.url, args.mode);
    return getState({ url: args.url });
}

// A custom list's asset key is its URL, which may carry a token: never
// hand a URL back over the API.
const sanitizeAssetKey = assetKey =>
    typeof assetKey === 'string' && assetKey.includes('://')
        ? '(custom list)'
        : assetKey;

const UPDATE_FILTERS_TIMEOUT_MS = 10 * 60 * 1000;

function updateFilters() {
    return new Promise(resolve => {
        let settled = false;
        const finish = outcome => {
            if ( settled ) { return; }
            settled = true;
            unsubscribe();
            clearTimeout(timer);
            resolve(outcome);
        };
        // Registered before starting, so a cycle which completes
        // immediately (nothing obsolete) is still observed. A cycle
        // already running is joined and upgraded to manual, matching
        // the dashboard's "Update now" (failure notification included).
        const unsubscribe = io.onUpdateDone(details => {
            finish({
                started: true,
                completed: true,
                aborted: details.aborted === true,
                updated: details.updated.map(sanitizeAssetKey),
                failed: details.failed.map(failure => ({
                    asset: sanitizeAssetKey(failure.assetKey),
                    kind: failure.kind ?? null,
                    statusCode: failure.statusCode ?? null,
                })),
            });
        });
        const timer = setTimeout(( ) => {
            finish({ started: true, completed: false, timeout: true });
        }, UPDATE_FILTERS_TIMEOUT_MS);
        µb.scheduleAssetUpdater({
            now: true,
            fetchDelay: 100,
            auto: true,
            manual: true,
        });
    });
}

function getStats() {
    return {
        apiVersion: TIEFOX_API_VERSION,
        version: vAPI.app.version,
        ready: µb.readyToFilter === true,
        // Cumulative since install (persisted), unless the user turned
        // request statistics off in hidden settings.
        blockedCount: µb.requestStats.blockedCount,
        allowedCount: µb.requestStats.allowedCount,
        selectedFilterListCount: µb.selectedFilterLists.length,
        availableFilterListCount:
            Object.keys(µb.availableFilterLists).length,
        badListCount: µb.badLists.size,
        autoUpdate: µb.userSettings.autoUpdate !== false,
        updating: io.isUpdating(),
    };
}

/******************************************************************************/

function hello() {
    return {
        apiVersion: TIEFOX_API_VERSION,
        version: vAPI.app.version,
        geckoId: 'tieblock-origin@seasea1010.github.io',
        capabilities: [
            'hello', 'getState', 'toggleTrustedSite', 'pauseSite',
            'setPreset', 'updateFilters', 'getStats',
        ],
    };
}

const handleTieFoxApiRequest = createTieFoxApiHandler({
    hello,
    getState,
    toggleTrustedSite,
    pauseSite,
    setPreset,
    updateFilters,
    getStats,
});

// External messaging. Firefox ignores externally_connectable.ids, so
// the sender ID allowlist check inside the handler (seasea-fork.js)
// is the only gate: every message from any other extension ID is
// rejected. Do not remove that check.
const browser = globalThis.browser ?? globalThis.chrome;
if ( browser?.runtime?.onMessageExternal ) {
    browser.runtime.onMessageExternal.addListener(
        (request, sender, sendResponse) => {
            handleTieFoxApiRequest(request, sender?.id).then(sendResponse);
            return true; // response is asynchronous
        }
    );
}
