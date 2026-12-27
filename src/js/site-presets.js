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

// seasea fork: per-site presets (strict / normal / off) and a 10-minute
// pause. The state lives in its own storage key and its own dynamic
// filtering instance: the user's own dynamic rules and trusted-sites list
// are never rewritten by a preset, except that "off" *is* the trusted
// sites list (same semantics as the popup power button).

import {
    applySitePresetChoice,
    cancelSitePause,
    hostnameMatchesPresetEntry,
    isPresetEligibleURL,
    matchingPresetEntries,
    nextSitePauseExpiry,
    normalizeSitePresetState,
    pruneExpiredSitePauses,
    sitePresetMode,
    startSitePause,
} from './seasea-fork.js';

import { filteringBehaviorChanged } from './broadcast.js';
import { hostnameFromURI } from './uri-utils.js';
import { presetFirewall } from './filtering-engines.js';
import µb from './background.js';

/******************************************************************************/

const STORAGE_KEY = 'sitePresetsV1';
const ALARM_NAME = 'sitePresetPause';

let state = normalizeSitePresetState(undefined);
let loaded = false;
let pauseTimer;

/******************************************************************************/

function rebuildPresetFirewall() {
    presetFirewall.reset();
    for ( const hostname of state.strict ) {
        presetFirewall.setCell(hostname, '*', '3p-script', 1);
        presetFirewall.setCell(hostname, '*', '3p-frame', 1);
    }
}

function saveState() {
    return vAPI.storage.set({ [STORAGE_KEY]: state });
}

// Filtering changed for the given preset entries: drop cached decisions
// of every tab showing an entry's hostname or a subdomain of it (entries
// apply to subdomains, and removing a parent entry also affects sibling
// subdomains) and refresh their toolbar icons.
function refreshEntries(entries) {
    if ( entries.length === 0 ) { return; }
    filteringBehaviorChanged({ hostname: entries[0] });
    for ( const [ tabId, pageStore ] of µb.pageStores ) {
        const affected = entries.some(entry =>
            hostnameMatchesPresetEntry(entry, pageStore.tabHostname)
        );
        if ( affected === false ) { continue; }
        pageStore.netFilteringCache.empty();
        µb.updateToolbarIcon(tabId, 0b111);
    }
}

// Entries present before/after a mutation, so tabs under a removed
// parent entry are refreshed even when the change was made from a
// subdomain's popup.
function presetEntryKeys() {
    return new Set([ ...state.strict, ...Object.keys(state.pauses) ]);
}

function changedEntries(before) {
    const after = presetEntryKeys();
    return [ ...before, ...after ].filter(entry =>
        before.has(entry) !== after.has(entry)
    );
}

function schedulePauseExpiry() {
    const next = nextSitePauseExpiry(state);
    if ( pauseTimer === undefined ) {
        pauseTimer = vAPI.defer.create(expireSitePauses);
    }
    pauseTimer.off();
    if ( next === 0 ) {
        vAPI.alarms.clear(ALARM_NAME);
        return;
    }
    // Double-armed: the defer timer covers a running background page, the
    // alarm covers suspension/restart (processed at startup, and also
    // directly when it fires while running -- see start.js). The stored
    // absolute expiry is the source of truth either way.
    pauseTimer.on(Math.max(next - Date.now(), 1));
    vAPI.alarms.create(ALARM_NAME, { when: next });
}

/******************************************************************************/

export async function loadSitePresets() {
    if ( loaded ) { return; }
    loaded = true;
    try {
        const bin = await vAPI.storage.get(STORAGE_KEY);
        state = normalizeSitePresetState(bin?.[STORAGE_KEY]);
    } catch {
        state = normalizeSitePresetState(undefined);
    }
    rebuildPresetFirewall();
    // Pauses which expired while the browser was closed end here, before
    // filtering starts.
    const expired = pruneExpiredSitePauses(state, Date.now());
    if ( expired.length !== 0 ) {
        saveState();
    }
    schedulePauseExpiry();
}

// Pause/strict entries apply to subdomains too, matching the trusted
// sites suffix semantics and the dynamic-filtering parent walk, so
// network, cosmetic and scriptlet filtering all pause over the same
// range the popup displays.
export function isSitePaused(hostname) {
    if ( typeof hostname !== 'string' || hostname === '' ) { return false; }
    const now = Date.now();
    return matchingPresetEntries(Object.keys(state.pauses), hostname)
        .some(entry => state.pauses[entry] > now);
}

export function isStrictSite(hostname) {
    return matchingPresetEntries(state.strict, hostname).length !== 0;
}

// Hostnames currently paused, for embedding into the scriptlet early
// bailout matcher (see scriptlet-filtering.js).
export function pausedHostnames() {
    const now = Date.now();
    return Object.keys(state.pauses).filter(hn => state.pauses[hn] > now);
}

export function sitePresetInfo(url) {
    const hostname = hostnameFromURI(url);
    if ( hostname === '' || isPresetEligibleURL(url) === false ) {
        return { hostname, mode: 'normal', pauseUntil: 0, eligible: false };
    }
    const info = sitePresetMode(
        state,
        hostname,
        µb.trustedSites.isTrusted(url),
        Date.now()
    );
    return {
        hostname,
        mode: info.mode,
        pauseUntil: info.pauseUntil,
        eligible: true,
    };
}

// Snapshot for backupUserData: presets travel with the backup, and a
// restore replaces the in-memory state with the restored one (see
// restoreSitePresets), so pre-restore state can never be written back
// over the cleared storage by a late timer/alarm.
export function sitePresetStateSnapshot() {
    return structuredClone(state);
}

export async function restoreSitePresets(raw) {
    state = normalizeSitePresetState(raw);
    pruneExpiredSitePauses(state, Date.now());
    rebuildPresetFirewall();
    schedulePauseExpiry();
    await saveState();
}

/******************************************************************************/

// mode: 'strict' | 'normal' | 'off'
// Non-http(s) pages (including uBO's fake *-scheme hostnames) are
// rejected here as well as in the popup UI: the message alone must not
// be able to create a preset for them.
export function setSitePreset(url, mode) {
    if ( isPresetEligibleURL(url) === false ) { return; }
    const hostname = hostnameFromURI(url);
    if ( hostname === '' ) { return; }
    if ( mode !== 'strict' && mode !== 'normal' && mode !== 'off' ) {
        return;
    }
    const before = presetEntryKeys();
    const wasPaused = isSitePaused(hostname);
    const changed = applySitePresetChoice(state, hostname, mode);
    if ( changed ) {
        rebuildPresetFirewall();
        saveState();
        schedulePauseExpiry();
    }
    // "off" is the trusted-sites list; leaving "off" removes every
    // directive which trusts this URL, exactly like the power button.
    // A strict designation is kept while off (see seasea-fork.js).
    if ( mode === 'off' ) {
        µb.toggleTrustedStatus(url, '', true);
    } else if ( µb.trustedSites.isTrusted(url) ) {
        µb.toggleTrustedStatus(url, '', false);
    }
    if ( changed || wasPaused ) {
        refreshEntries([ hostname, ...changedEntries(before) ]);
    }
}

// action: 'start' | 'cancel'
export function pauseSite(url, action) {
    if ( isPresetEligibleURL(url) === false ) { return; }
    const hostname = hostnameFromURI(url);
    if ( hostname === '' ) { return; }
    const before = presetEntryKeys();
    if ( action === 'start' ) {
        // Pausing an already-trusted (off) site is meaningless.
        if ( µb.trustedSites.isTrusted(url) ) { return; }
        startSitePause(state, hostname, Date.now());
    } else if ( action === 'cancel' ) {
        if ( cancelSitePause(state, hostname) === false ) { return; }
    } else {
        return;
    }
    saveState();
    schedulePauseExpiry();
    refreshEntries([ hostname, ...changedEntries(before) ]);
}

// Called by the power-button path: an explicit trusted-status toggle ends
// any running pause applying to the hostname (including a parent's).
export function clearSitePause(url) {
    if ( isPresetEligibleURL(url) === false ) { return false; }
    const hostname = hostnameFromURI(url);
    if ( hostname === '' ) { return false; }
    const before = presetEntryKeys();
    if ( cancelSitePause(state, hostname) === false ) { return false; }
    saveState();
    schedulePauseExpiry();
    refreshEntries([ hostname, ...changedEntries(before) ]);
    return true;
}

// Idempotent: sweep every expired pause, refresh those entries (and
// their subdomains), and re-arm the timer/alarm for the next expiry.
export function expireSitePauses() {
    const expired = pruneExpiredSitePauses(state, Date.now());
    if ( expired.length !== 0 ) {
        saveState();
        refreshEntries(expired);
    }
    schedulePauseExpiry();
}

export { ALARM_NAME as sitePresetAlarmName };
