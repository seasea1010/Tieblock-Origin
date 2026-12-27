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

// seasea fork: dependency-free pure logic, shared by the background page
// and by tools/test-seasea-fork.mjs (Node). Keep this module import-free.

/******************************************************************************/

export const SITE_PAUSE_DURATION_MS = 10 * 60 * 1000;
export const UPDATE_FAILURE_NOTIFY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_AFTER_CAP_MS = 4 * 60 * 60 * 1000;

// Filter lists which must be re-fetched at most 4 hours after their last
// successful update, regardless of the Expires value they declare: these
// carry the fast-moving anti-adblock fixes, and a stale copy is exactly
// how ads come back.
export const UPDATE_AFTER_CAPPED_ASSETS = new Set([
    'ublock-filters',
    'ublock-quick-fixes',
]);

export function capUpdateAfterTime(assetKey, updateAfterMs) {
    if ( UPDATE_AFTER_CAPPED_ASSETS.has(assetKey) === false ) {
        return updateAfterMs;
    }
    if ( typeof updateAfterMs !== 'number' || updateAfterMs <= 0 ) {
        return UPDATE_AFTER_CAP_MS;
    }
    return Math.min(updateAfterMs, UPDATE_AFTER_CAP_MS);
}

/******************************************************************************/
// Site presets state: { strict: [hostname...], pauses: {hostname: untilMs} }
// "off" is not stored here: it is the existing trusted-sites list.
// "normal" is the absence of any entry.

// A preset/pause entry applies to its hostname and every subdomain of
// it -- the same suffix semantics as a trusted-sites directive and as
// the dynamic-filtering engine's parent walk, so that what the popup
// displays for a subdomain is what is actually in effect there.
export function hostnameMatchesPresetEntry(entry, hostname) {
    if ( typeof entry !== 'string' || entry === '' ) { return false; }
    if ( typeof hostname !== 'string' || hostname === '' ) { return false; }
    return hostname === entry || hostname.endsWith(`.${entry}`);
}

// Entries (from a list of hostnames) which apply to hostname, i.e. the
// hostname itself and its ancestors present in the list.
export function matchingPresetEntries(entries, hostname) {
    return entries.filter(entry =>
        hostnameMatchesPresetEntry(entry, hostname)
    );
}

// Presets only make sense on real web pages. Non-http(s) schemes are
// normalized by uBO into fake hostnames (extensions.chrome-scheme,
// file-scheme, behind-the-scene, ...); those must never acquire a
// preset, whether the URL arrives raw (chrome://extensions/) or already
// normalized (https://extensions.chrome-scheme/).
export function isPresetEligibleURL(url) {
    if ( typeof url !== 'string' || url === '' ) { return false; }
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if ( parsed.protocol !== 'http:' && parsed.protocol !== 'https:' ) {
        return false;
    }
    const hostname = parsed.hostname;
    if ( hostname === '' || hostname === 'behind-the-scene' ) {
        return false;
    }
    const lastLabel = hostname.slice(hostname.lastIndexOf('.') + 1);
    return lastLabel.endsWith('-scheme') === false;
}

export function normalizeSitePresetState(raw) {
    const state = { strict: [], pauses: {} };
    if ( raw instanceof Object === false ) { return state; }
    // Drop fake hostnames (behind-the-scene, *-scheme): presets must
    // never apply to browser-internal pages, including entries stored
    // before that was enforced.
    const isFakeHostname = hn =>
        hn === 'behind-the-scene' ||
        hn.slice(hn.lastIndexOf('.') + 1).endsWith('-scheme');
    if ( Array.isArray(raw.strict) ) {
        for ( const hn of raw.strict ) {
            if ( typeof hn !== 'string' || hn === '' ) { continue; }
            if ( isFakeHostname(hn) ) { continue; }
            if ( state.strict.includes(hn) ) { continue; }
            state.strict.push(hn);
        }
    }
    if ( raw.pauses instanceof Object && Array.isArray(raw.pauses) === false ) {
        for ( const [ hn, until ] of Object.entries(raw.pauses) ) {
            if ( hn === '' || isFakeHostname(hn) ) { continue; }
            if ( typeof until !== 'number' || Number.isFinite(until) === false ) {
                continue;
            }
            state.pauses[hn] = until;
        }
    }
    return state;
}

// Display/effective mode. Priority: pause > off (trusted) > strict > normal.
// The strict designation survives being turned off, so turning a site back
// on returns it to strict rather than normal. Entries set on a parent
// hostname apply here too (see hostnameMatchesPresetEntry), so a
// subdomain displays the mode which is actually in effect on it.
export function sitePresetMode(state, hostname, isTrusted, now) {
    let pauseUntil = 0;
    for ( const entry of matchingPresetEntries(
        Object.keys(state.pauses), hostname
    ) ) {
        pauseUntil = Math.max(pauseUntil, state.pauses[entry] || 0);
    }
    if ( pauseUntil > now ) {
        return { mode: 'paused', pauseUntil };
    }
    if ( isTrusted ) {
        return { mode: 'off', pauseUntil: 0 };
    }
    if ( matchingPresetEntries(state.strict, hostname).length !== 0 ) {
        return { mode: 'strict', pauseUntil: 0 };
    }
    return { mode: 'normal', pauseUntil: 0 };
}

// Apply a preset choice to the stored layer. Only the strict list and the
// pause entries live here; trusted-site changes are the caller's job.
// Any explicit choice ends every pause applying to the hostname
// (including one set on a parent hostname). Choosing 'normal' likewise
// removes every strict entry applying to the hostname, so pressing
// Normal on a subdomain clears a strict designation inherited from its
// parent -- display and effect stay in agreement. Entries set on
// subdomains of hostname are left alone: they do not affect hostname
// itself. Returns true if the stored state changed.
export function applySitePresetChoice(state, hostname, mode) {
    let changed = false;
    for ( const entry of matchingPresetEntries(
        Object.keys(state.pauses), hostname
    ) ) {
        delete state.pauses[entry];
        changed = true;
    }
    if ( mode === 'strict' ) {
        if ( matchingPresetEntries(state.strict, hostname).length === 0 ) {
            state.strict.push(hostname);
            changed = true;
        }
    } else if ( mode === 'normal' ) {
        const kept = state.strict.filter(entry =>
            hostnameMatchesPresetEntry(entry, hostname) === false
        );
        if ( kept.length !== state.strict.length ) {
            state.strict = kept;
            changed = true;
        }
    }
    // mode 'off' deliberately keeps the strict designation.
    return changed;
}

export function startSitePause(state, hostname, now) {
    const until = now + SITE_PAUSE_DURATION_MS;
    state.pauses[hostname] = until;
    return until;
}

// Cancels every pause applying to hostname, including one set on a
// parent hostname: pressing Resume on a subdomain ends the inherited
// pause rather than leaving the display saying "paused".
export function cancelSitePause(state, hostname) {
    let changed = false;
    for ( const entry of matchingPresetEntries(
        Object.keys(state.pauses), hostname
    ) ) {
        delete state.pauses[entry];
        changed = true;
    }
    return changed;
}

// Remove every expired pause. Returns the hostnames which expired, so the
// caller can refresh filtering for exactly those. Idempotent.
export function pruneExpiredSitePauses(state, now) {
    const expired = [];
    for ( const [ hn, until ] of Object.entries(state.pauses) ) {
        if ( until > now ) { continue; }
        delete state.pauses[hn];
        expired.push(hn);
    }
    return expired;
}

export function nextSitePauseExpiry(state) {
    let next = 0;
    for ( const until of Object.values(state.pauses) ) {
        if ( next === 0 || until < next ) { next = until; }
    }
    return next;
}

/******************************************************************************/
// Filter-list update failure notification throttling.
// history: { assetKey: lastNotifiedAtMs }
// A manual update always notifies. An automatic update notifies only if at
// least one failed asset was not already notified about within the last
// 24 hours (a newly failing asset therefore re-triggers a notification,
// while the same set failing again stays quiet). Assets which updated
// successfully are cleared from the history by the caller.

export function decideUpdateFailureNotification(
    failures,
    history,
    now,
    manual
) {
    const assetKeys = [];
    for ( const failure of failures ) {
        const assetKey = typeof failure === 'string'
            ? failure
            : failure.assetKey;
        if ( typeof assetKey !== 'string' || assetKey === '' ) { continue; }
        if ( assetKeys.includes(assetKey) ) { continue; }
        assetKeys.push(assetKey);
    }
    if ( assetKeys.length === 0 ) {
        return { notify: false, assetKeys, history };
    }
    const hasUnnotified = assetKeys.some(assetKey => {
        const last = history[assetKey];
        return typeof last !== 'number' ||
            now - last >= UPDATE_FAILURE_NOTIFY_INTERVAL_MS;
    });
    const notify = manual === true || hasUnnotified;
    if ( notify ) {
        for ( const assetKey of assetKeys ) {
            history[assetKey] = now;
        }
    }
    return { notify, assetKeys, history };
}

// Stored history must be a plain object; anything else (an array from a
// corrupted/foreign write, a string, ...) is treated as empty rather
// than crashing or being mutated into a weird shape.
export function normalizeUpdateFailureHistory(raw) {
    if ( raw instanceof Object === false || Array.isArray(raw) ) {
        return {};
    }
    const history = {};
    for ( const [ assetKey, last ] of Object.entries(raw) ) {
        if ( typeof last === 'number' && Number.isFinite(last) ) {
            history[assetKey] = last;
        }
    }
    return history;
}

export function clearUpdateFailureHistory(history, assetKeys) {
    let changed = false;
    for ( const assetKey of assetKeys ) {
        if ( Object.hasOwn(history, assetKey) === false ) { continue; }
        delete history[assetKey];
        changed = true;
    }
    return changed;
}

/******************************************************************************/
// Asset display / obsolescence helpers.

// A list with no remote URL (e.g. this fork's bundled YouTube list, or
// the internal assets.json) can never be "in need of an update": it is
// exactly as fresh as the installed package. Only lists which can be
// fetched from a remote server may be reported obsolete.
export function hasRemoteAssetURL(assetKey, contentURLs) {
    if ( typeof assetKey === 'string' && /^[a-z-]+:\/\//.test(assetKey) ) {
        return true;
    }
    const urls = Array.isArray(contentURLs)
        ? contentURLs
        : [ contentURLs ];
    return urls.some(url =>
        typeof url === 'string' && /^[a-z-]+:\/\//.test(url)
    );
}

// Name shown in the update-failure notification. A custom list's asset
// key is its URL, which may carry a token in its query string, so a URL
// must never be shown verbatim -- neither as a fallback for a missing
// title nor when the title itself is (or contains) a URL. The caller
// supplies the localized fallback ("a custom list").
export function sanitizeAssetDisplayName(title, assetKey, fallback) {
    let name = typeof title === 'string' ? title.trim() : '';
    if ( name === '' ) {
        name = typeof assetKey === 'string' ? assetKey : '';
    }
    if ( name === '' || name.includes('://') ) {
        name = fallback;
    }
    return name.length > 60 ? `${name.slice(0, 60)}…` : name;
}

/******************************************************************************/
// TieFox integration API (external messaging).
//
// The fork exposes a small, fixed command set to exactly one external
// extension: the TieFox companion extension bundled with the TieFox browser.
// The companion's gecko ID is fixed below and re-checked here against
// the sender of every message. Firefox ignores externally_connectable
// .ids, so this allowlist is the only gate. If TieFox ever bridges
// through a different extension (or a native channel presenting a
// different sender ID), this constant is the only place to change.
//
// Wire format: request { what: '<command>', apiVersion?: 1, ...args },
// response { ok: true, result } or
// { ok: false, error: { code, message } }. Unknown commands, unknown
// argument fields and ill-typed arguments are rejected, never coerced.

export const TIEFOX_API_VERSION = 1;

// Gecko ID of the TieFox companion extension (built into TieFox).
export const TIEFOX_COMPANION_EXTENSION_ID =
    'tiefox-companion@seasea1010.github.io';

export const TIEFOX_API_ALLOWED_EXTENSION_IDS = [
    TIEFOX_COMPANION_EXTENSION_ID,
];

const TIEFOX_API_COMMANDS = {
    // Handshake: apiVersion, Tieblock version, capability list.
    hello: [],
    // tabId and/or url optional: with neither, only global state.
    getState: [ 'tabId', 'url', 'hostname' ],
    // state optional: omitted means toggle.
    toggleTrustedSite: [ 'url', 'hostname', 'state' ],
    pauseSite: [ 'url', 'hostname', 'action' ],
    setPreset: [ 'url', 'hostname', 'mode' ],
    updateFilters: [],
    getStats: [],
};

const isPlainObject = value =>
    value instanceof Object && Array.isArray(value) === false;

// A bare hostname as TieFox's settings UI would hold it: no scheme, port,
// path or userinfo, dot-separated labels of letters/digits/hyphens (IDN
// must arrive as punycode, which matches this shape). Fake uBO hostnames
// (behind-the-scene, *-scheme) are rejected like everywhere else.
export function isValidApiHostname(hostname) {
    if ( typeof hostname !== 'string' ) { return false; }
    if ( hostname.length === 0 || hostname.length > 253 ) { return false; }
    if ( hostname === 'behind-the-scene' ) { return false; }
    const labels = hostname.split('.');
    if ( labels.length < 2 ) { return false; }
    if ( labels[labels.length - 1].endsWith('-scheme') ) { return false; }
    return labels.every(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
    );
}

// Validate one external request. Returns { ok: true, command, args }
// with args normalized (hostname folded into an https URL), or
// { ok: false, error: { code, message } }.
export function validateTieFoxApiRequest(request, senderId) {
    const fail = (code, message) => ({ ok: false, error: { code, message } });
    if ( TIEFOX_API_ALLOWED_EXTENSION_IDS.includes(senderId) === false ) {
        return fail('forbidden-sender', 'sender is not allowed');
    }
    if ( isPlainObject(request) === false ) {
        return fail('bad-request', 'request must be an object');
    }
    const command = request.what;
    if ( typeof command !== 'string' ||
        Object.hasOwn(TIEFOX_API_COMMANDS, command) === false ) {
        return fail('unknown-command', 'unknown command');
    }
    if ( request.apiVersion !== undefined &&
        request.apiVersion !== TIEFOX_API_VERSION ) {
        return fail('bad-request', 'unsupported apiVersion');
    }
    const allowedFields = new Set([
        'what', 'apiVersion', ...TIEFOX_API_COMMANDS[command],
    ]);
    for ( const field of Object.keys(request) ) {
        if ( allowedFields.has(field) === false ) {
            return fail('bad-request', `unknown field: ${field}`);
        }
    }
    const args = {};
    if ( request.tabId !== undefined ) {
        if ( Number.isInteger(request.tabId) === false ||
            request.tabId < 0 || request.tabId > 2147483647 ) {
            return fail('bad-request', 'tabId must be a non-negative integer');
        }
        args.tabId = request.tabId;
    }
    if ( request.url !== undefined && request.hostname !== undefined ) {
        return fail('bad-request', 'give url or hostname, not both');
    }
    if ( request.url !== undefined ) {
        if ( typeof request.url !== 'string' ||
            request.url.length > 2048 ||
            isPresetEligibleURL(request.url) === false ) {
            return fail('bad-request', 'url must be an http(s) page URL');
        }
        args.url = request.url;
    }
    if ( request.hostname !== undefined ) {
        if ( isValidApiHostname(request.hostname) === false ) {
            return fail('bad-request', 'hostname is not a valid hostname');
        }
        args.hostname = request.hostname.toLowerCase();
        args.url = `https://${args.hostname}/`;
    }
    switch ( command ) {
    case 'toggleTrustedSite':
        if ( args.url === undefined ) {
            return fail('bad-request', 'url or hostname is required');
        }
        if ( request.state !== undefined ) {
            if ( typeof request.state !== 'boolean' ) {
                return fail('bad-request', 'state must be a boolean');
            }
            args.state = request.state;
        }
        break;
    case 'pauseSite':
        if ( args.url === undefined ) {
            return fail('bad-request', 'url or hostname is required');
        }
        if ( request.action !== 'start' && request.action !== 'cancel' ) {
            return fail('bad-request', "action must be 'start' or 'cancel'");
        }
        args.action = request.action;
        break;
    case 'setPreset':
        if ( args.url === undefined ) {
            return fail('bad-request', 'url or hostname is required');
        }
        if ( request.mode !== 'strict' && request.mode !== 'normal' &&
            request.mode !== 'off' ) {
            return fail('bad-request',
                "mode must be 'strict', 'normal' or 'off'");
        }
        args.mode = request.mode;
        break;
    default:
        break;
    }
    return { ok: true, command, args };
}

// Build the message handler around injected implementations, so the
// validation/dispatch layer is testable without a browser. Each dep is
// called with the normalized args and may return a value or a promise;
// a dep may throw { code, message } for a domain error, anything else
// becomes a sanitized internal error (no stack, no internal detail).
export function createTieFoxApiHandler(deps) {
    return async (request, senderId) => {
        const validated = validateTieFoxApiRequest(request, senderId);
        if ( validated.ok === false ) { return validated; }
        const dep = deps[validated.command];
        if ( typeof dep !== 'function' ) {
            return {
                ok: false,
                error: { code: 'unavailable', message: 'command unavailable' },
            };
        }
        try {
            const result = await dep(validated.args);
            return { ok: true, result: result ?? null };
        } catch ( ex ) {
            if ( ex instanceof Object &&
                typeof ex.code === 'string' &&
                typeof ex.message === 'string' ) {
                return { ok: false, error: { code: ex.code, message: ex.message } };
            }
            return {
                ok: false,
                error: { code: 'internal', message: 'internal error' },
            };
        }
    };
}
