#!/usr/bin/env node
// seasea fork: self-tests for the pure logic in src/js/seasea-fork.js.
// Run: node tools/test-seasea-fork.mjs
// Not part of the extension package (tools/ is never copied into it).

import {
    SITE_PAUSE_DURATION_MS,
    UPDATE_AFTER_CAP_MS,
    applySitePresetChoice,
    cancelSitePause,
    TIEFOX_COMPANION_EXTENSION_ID,
    capUpdateAfterTime,
    createTieFoxApiHandler,
    clearUpdateFailureHistory,
    decideUpdateFailureNotification,
    hasRemoteAssetURL,
    hostnameMatchesPresetEntry,
    isPresetEligibleURL,
    isValidApiHostname,
    matchingPresetEntries,
    nextSitePauseExpiry,
    normalizeSitePresetState,
    normalizeUpdateFailureHistory,
    pruneExpiredSitePauses,
    sanitizeAssetDisplayName,
    validateTieFoxApiRequest,
    sitePresetMode,
    startSitePause,
} from '../src/js/seasea-fork.js';

import assert from 'node:assert/strict';

let passed = 0;
const check = (name, fn) => {
    fn();
    passed += 1;
    console.log(`ok - ${name}`);
};

/******************************************************************************/
// Site preset state transitions

check('normalize drops junk', () => {
    const state = normalizeSitePresetState({
        strict: [ 'a.example', 'a.example', '', 42 ],
        pauses: { 'b.example': 123, 'c.example': 'soon', '': 1 },
    });
    assert.deepEqual(state, {
        strict: [ 'a.example' ],
        pauses: { 'b.example': 123 },
    });
    assert.deepEqual(normalizeSitePresetState(undefined), {
        strict: [],
        pauses: {},
    });
});

check('strict -> off -> back on returns to strict', () => {
    const state = normalizeSitePresetState(undefined);
    const hn = 'example.com';
    const now = 1000000;
    assert.equal(sitePresetMode(state, hn, false, now).mode, 'normal');
    applySitePresetChoice(state, hn, 'strict');
    assert.equal(sitePresetMode(state, hn, false, now).mode, 'strict');
    // Turning off only touches the trusted list; strict is kept.
    applySitePresetChoice(state, hn, 'off');
    assert.equal(sitePresetMode(state, hn, true, now).mode, 'off');
    assert.equal(sitePresetMode(state, hn, false, now).mode, 'strict');
    // Choosing normal explicitly clears strict.
    applySitePresetChoice(state, hn, 'normal');
    assert.equal(sitePresetMode(state, hn, false, now).mode, 'normal');
});

check('pause wins over off and strict, expiry restores strict', () => {
    const state = normalizeSitePresetState(undefined);
    const hn = 'example.com';
    const now = 1000000;
    applySitePresetChoice(state, hn, 'strict');
    const until = startSitePause(state, hn, now);
    assert.equal(until, now + SITE_PAUSE_DURATION_MS);
    assert.deepEqual(sitePresetMode(state, hn, true, now), {
        mode: 'paused',
        pauseUntil: until,
    });
    assert.equal(
        sitePresetMode(state, hn, false, until).mode,
        'strict'
    );
});

check('explicit preset choice ends a pause', () => {
    const state = normalizeSitePresetState(undefined);
    const hn = 'example.com';
    startSitePause(state, hn, 1000);
    applySitePresetChoice(state, hn, 'normal');
    assert.deepEqual(state.pauses, {});
});

check('prune expired pauses is idempotent and selective', () => {
    const state = normalizeSitePresetState({
        strict: [],
        pauses: { 'a.example': 100, 'b.example': 5000, 'c.example': 200 },
    });
    assert.deepEqual(pruneExpiredSitePauses(state, 1000).sort(),
        [ 'a.example', 'c.example' ]);
    assert.deepEqual(pruneExpiredSitePauses(state, 1000), []);
    assert.equal(nextSitePauseExpiry(state), 5000);
    assert.equal(cancelSitePause(state, 'b.example'), true);
    assert.equal(cancelSitePause(state, 'b.example'), false);
    assert.equal(nextSitePauseExpiry(state), 0);
});

/******************************************************************************/
// Update-after cap

check('update-after cap only applies to the fast-moving lists', () => {
    const day = 24 * 60 * 60 * 1000;
    assert.equal(capUpdateAfterTime('ublock-filters', day),
        UPDATE_AFTER_CAP_MS);
    assert.equal(capUpdateAfterTime('ublock-quick-fixes', 7 * day),
        UPDATE_AFTER_CAP_MS);
    // Below the cap: unchanged (parseExpires floors at 4h anyway).
    assert.equal(capUpdateAfterTime('ublock-filters', UPDATE_AFTER_CAP_MS),
        UPDATE_AFTER_CAP_MS);
    assert.equal(capUpdateAfterTime('easylist', day), day);
    assert.equal(capUpdateAfterTime('ublock-filters', 0),
        UPDATE_AFTER_CAP_MS);
});

/******************************************************************************/
// Update failure notification throttling

check('auto failure notifies once, same set stays quiet for 24h', () => {
    const history = {};
    const t0 = 100000000;
    const failures = [ { assetKey: 'easylist' }, { assetKey: 'JPN-1' } ];
    let decision = decideUpdateFailureNotification(
        failures, history, t0, false);
    assert.equal(decision.notify, true);
    assert.deepEqual(decision.assetKeys, [ 'easylist', 'JPN-1' ]);
    decision = decideUpdateFailureNotification(
        failures, history, t0 + 60 * 60 * 1000, false);
    assert.equal(decision.notify, false);
    decision = decideUpdateFailureNotification(
        failures, history, t0 + 24 * 60 * 60 * 1000, false);
    assert.equal(decision.notify, true);
});

check('a newly failing list re-triggers within 24h', () => {
    const history = { easylist: 1000 };
    const decision = decideUpdateFailureNotification(
        [ { assetKey: 'easylist' }, { assetKey: 'ublock-filters' } ],
        history,
        2000,
        false
    );
    assert.equal(decision.notify, true);
    assert.equal(history['ublock-filters'], 2000);
    assert.equal(history.easylist, 2000);
});

check('manual update always notifies', () => {
    const history = { easylist: 1000 };
    const decision = decideUpdateFailureNotification(
        [ { assetKey: 'easylist' } ], history, 2000, true);
    assert.equal(decision.notify, true);
});

check('success clears history so next failure is news again', () => {
    const history = { easylist: 1000, 'JPN-1': 1000 };
    assert.equal(clearUpdateFailureHistory(history, [ 'easylist' ]), true);
    assert.equal(clearUpdateFailureHistory(history, [ 'easylist' ]), false);
    const decision = decideUpdateFailureNotification(
        [ { assetKey: 'easylist' } ], history, 2000, false);
    assert.equal(decision.notify, true);
});

check('empty / duplicate failures are handled', () => {
    const history = {};
    assert.equal(decideUpdateFailureNotification(
        [], history, 1000, true).notify, false);
    const decision = decideUpdateFailureNotification(
        [ { assetKey: 'a' }, { assetKey: 'a' }, { assetKey: '' } ],
        history, 1000, false);
    assert.deepEqual(decision.assetKeys, [ 'a' ]);
});

/******************************************************************************/
// Subdomain semantics: display must match effect

check('preset entries match subdomains, not lookalikes', () => {
    assert.equal(hostnameMatchesPresetEntry('example.com', 'example.com'), true);
    assert.equal(hostnameMatchesPresetEntry('example.com', 'a.example.com'), true);
    assert.equal(hostnameMatchesPresetEntry('example.com', 'a.b.example.com'), true);
    assert.equal(hostnameMatchesPresetEntry('example.com', 'badexample.com'), false);
    assert.equal(hostnameMatchesPresetEntry('example.com', 'example.com.evil.com'), false);
    assert.equal(hostnameMatchesPresetEntry('a.example.com', 'example.com'), false);
    assert.equal(hostnameMatchesPresetEntry('', 'example.com'), false);
    assert.deepEqual(
        matchingPresetEntries([ 'example.com', 'other.com' ], 'a.example.com'),
        [ 'example.com' ]
    );
});

check('strict set on parent displays as strict on subdomain', () => {
    const state = normalizeSitePresetState(undefined);
    const now = 1000000;
    applySitePresetChoice(state, 'example.com', 'strict');
    assert.equal(sitePresetMode(state, 'a.example.com', false, now).mode, 'strict');
    assert.equal(sitePresetMode(state, 'other.com', false, now).mode, 'normal');
    // Pressing Strict again on the subdomain adds no redundant entry.
    applySitePresetChoice(state, 'a.example.com', 'strict');
    assert.deepEqual(state.strict, [ 'example.com' ]);
    // Pressing Normal on the subdomain clears the parent entry.
    applySitePresetChoice(state, 'a.example.com', 'normal');
    assert.deepEqual(state.strict, []);
    assert.equal(sitePresetMode(state, 'example.com', false, now).mode, 'normal');
});

check('strict set on subdomain does not leak to parent or siblings', () => {
    const state = normalizeSitePresetState(undefined);
    const now = 1000000;
    applySitePresetChoice(state, 'a.example.com', 'strict');
    assert.equal(sitePresetMode(state, 'x.a.example.com', false, now).mode, 'strict');
    assert.equal(sitePresetMode(state, 'example.com', false, now).mode, 'normal');
    assert.equal(sitePresetMode(state, 'b.example.com', false, now).mode, 'normal');
    // Normal on the parent leaves the subdomain entry alone.
    applySitePresetChoice(state, 'example.com', 'normal');
    assert.deepEqual(state.strict, [ 'a.example.com' ]);
});

check('pause set on parent displays and cancels from subdomain', () => {
    const state = normalizeSitePresetState(undefined);
    const now = 1000000;
    const until = startSitePause(state, 'example.com', now);
    assert.deepEqual(sitePresetMode(state, 'a.example.com', false, now), {
        mode: 'paused',
        pauseUntil: until,
    });
    // Resume on the subdomain ends the inherited pause.
    assert.equal(cancelSitePause(state, 'a.example.com'), true);
    assert.deepEqual(state.pauses, {});
    assert.equal(sitePresetMode(state, 'example.com', false, now).mode, 'normal');
    assert.equal(cancelSitePause(state, 'a.example.com'), false);
});

check('explicit preset choice on subdomain ends inherited pause', () => {
    const state = normalizeSitePresetState(undefined);
    const now = 1000000;
    startSitePause(state, 'example.com', now);
    applySitePresetChoice(state, 'a.example.com', 'strict');
    assert.deepEqual(state.pauses, {});
    assert.equal(sitePresetMode(state, 'a.example.com', false, now).mode, 'strict');
    assert.equal(sitePresetMode(state, 'b.example.com', false, now).mode, 'normal');
});

check('overlapping pauses report the latest expiry', () => {
    const state = normalizeSitePresetState({
        strict: [],
        pauses: { 'example.com': 5000, 'a.example.com': 9000 },
    });
    assert.deepEqual(sitePresetMode(state, 'a.example.com', false, 1000), {
        mode: 'paused',
        pauseUntil: 9000,
    });
    // Cancelling from the subdomain removes both applying entries.
    cancelSitePause(state, 'a.example.com');
    assert.deepEqual(state.pauses, {});
});

/******************************************************************************/
// Preset eligibility: only real http(s) pages

check('normalize drops fake-scheme entries stored by older builds', () => {
    const state = normalizeSitePresetState({
        strict: [ 'extensions.chrome-scheme', 'example.com' ],
        pauses: { 'file-scheme': 9999999999999, 'behind-the-scene': 1 },
    });
    assert.deepEqual(state, { strict: [ 'example.com' ], pauses: {} });
});

check('non-http(s) and fake-scheme pages are not preset-eligible', () => {
    assert.equal(isPresetEligibleURL('https://example.com/path'), true);
    assert.equal(isPresetEligibleURL('http://a.example.com:8080/'), true);
    assert.equal(isPresetEligibleURL('https://foo-scheme.example.com/'), true);
    assert.equal(isPresetEligibleURL('chrome://extensions/'), false);
    assert.equal(isPresetEligibleURL('file:///home/user/page.html'), false);
    assert.equal(isPresetEligibleURL('about:blank'), false);
    assert.equal(isPresetEligibleURL('chrome-extension://abc/popup.html'), false);
    // Normalized forms produced by uBO for the above:
    assert.equal(isPresetEligibleURL('https://extensions.chrome-scheme/'), false);
    assert.equal(isPresetEligibleURL('https://file-scheme/'), false);
    assert.equal(isPresetEligibleURL('https://behind-the-scene/'), false);
    assert.equal(isPresetEligibleURL(''), false);
    assert.equal(isPresetEligibleURL(undefined), false);
    assert.equal(isPresetEligibleURL('not a url'), false);
});

/******************************************************************************/
// Local-only lists are never obsolete

check('hasRemoteAssetURL distinguishes local-only lists', () => {
    assert.equal(hasRemoteAssetURL(
        'ublock-seasea-youtube', [ 'assets/seasea/youtube.txt' ]), false);
    assert.equal(hasRemoteAssetURL(
        'assets.json', [ 'assets/assets.json' ]), false);
    assert.equal(hasRemoteAssetURL(
        'easylist', [ 'https://example.com/list.txt' ]), true);
    assert.equal(hasRemoteAssetURL(
        'easylist', [ 'assets/local.txt', 'https://example.com/l.txt' ]), true);
    // Custom lists are keyed by their URL.
    assert.equal(hasRemoteAssetURL('https://example.com/l.txt', []), true);
    assert.equal(hasRemoteAssetURL('easylist', undefined), false);
    assert.equal(hasRemoteAssetURL('easylist', 'assets/local.txt'), false);
});

/******************************************************************************/
// Notification display names never leak a custom list URL

check('sanitizeAssetDisplayName rounds URLs to the fallback', () => {
    const fallback = 'a custom list';
    assert.equal(
        sanitizeAssetDisplayName('EasyList', 'easylist', fallback),
        'EasyList'
    );
    assert.equal(
        sanitizeAssetDisplayName('', 'easylist', fallback),
        'easylist'
    );
    assert.equal(
        sanitizeAssetDisplayName(
            '', 'https://example.com/l.txt?token=secret', fallback),
        fallback
    );
    assert.equal(
        sanitizeAssetDisplayName(
            'https://example.com/l.txt?token=secret',
            'https://example.com/l.txt?token=secret',
            fallback),
        fallback
    );
    assert.equal(
        sanitizeAssetDisplayName(
            'My list https://example.com/l.txt?token=secret',
            'https://example.com/l.txt',
            fallback),
        fallback
    );
    assert.equal(
        sanitizeAssetDisplayName(undefined, undefined, fallback),
        fallback
    );
    assert.equal(
        sanitizeAssetDisplayName('x'.repeat(80), 'k', fallback).length,
        61
    );
});

/******************************************************************************/
// Notification history shape guard

check('normalizeUpdateFailureHistory rejects arrays and junk', () => {
    assert.deepEqual(normalizeUpdateFailureHistory([ 'easylist' ]), {});
    assert.deepEqual(normalizeUpdateFailureHistory('easylist'), {});
    assert.deepEqual(normalizeUpdateFailureHistory(undefined), {});
    assert.deepEqual(
        normalizeUpdateFailureHistory({
            easylist: 123,
            'JPN-1': 'soon',
            other: Number.NaN,
        }),
        { easylist: 123 }
    );
});

/******************************************************************************/
// TieFox integration API validation + dispatch

const tiefoxId = TIEFOX_COMPANION_EXTENSION_ID;

check('tiefox api rejects foreign senders', () => {
    for ( const sender of [ 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', undefined, null, 42 ] ) {
        const r = validateTieFoxApiRequest({ what: 'getState' }, sender);
        assert.equal(r.ok, false);
        assert.equal(r.error.code, 'forbidden-sender');
    }
});

check('tiefox api rejects unknown commands and junk requests', () => {
    for ( const req of [
        { what: 'nukeEverything' },
        { what: '' },
        {},
        null,
        'getState',
        [ { what: 'getState' } ],
        { what: 'getState', apiVersion: 2 },
        { what: 'getState', apiVersion: '1' },
    ] ) {
        assert.equal(validateTieFoxApiRequest(req, tiefoxId).ok, false);
    }
});

check('tiefox api rejects unknown fields and bad argument types', () => {
    for ( const req of [
        { what: 'getStats', tabId: 1 },
        { what: 'getState', tabId: -1 },
        { what: 'getState', tabId: 1.5 },
        { what: 'getState', tabId: '3' },
        { what: 'getState', url: 'chrome://extensions/' },
        { what: 'getState', url: 'not a url' },
        { what: 'getState', url: 42 },
        { what: 'getState', url: 'https://example.com/', hostname: 'example.com' },
        { what: 'toggleTrustedSite' },
        { what: 'toggleTrustedSite', hostname: 'example.com', state: 'yes' },
        { what: 'pauseSite', hostname: 'example.com' },
        { what: 'pauseSite', hostname: 'example.com', action: 'forever' },
        { what: 'setPreset', hostname: 'example.com', mode: 'hardcore' },
        { what: 'setPreset', mode: 'strict' },
        { what: 'updateFilters', force: true },
    ] ) {
        const r = validateTieFoxApiRequest(req, tiefoxId);
        assert.equal(r.ok, false, JSON.stringify(req));
        assert.equal(r.error.code, 'bad-request');
    }
});

check('tiefox api hostname validation', () => {
    for ( const hn of [ 'example.com', 'sub.example.co.jp', 'xn--wgv71a.example' ] ) {
        assert.equal(isValidApiHostname(hn), true, hn);
    }
    for ( const hn of [
        'example', 'https://example.com', 'example.com/path',
        'example.com:8080', 'user@example.com', '-bad.example',
        'bad-.example', 'a..example', 'behind-the-scene',
        'extensions.chrome-scheme', '', 42, null,
    ] ) {
        assert.equal(isValidApiHostname(hn), false, String(hn));
    }
});

check('tiefox api normalizes hostname into an https url', () => {
    const r = validateTieFoxApiRequest(
        { what: 'setPreset', hostname: 'Sub.Example.COM', mode: 'strict' },
        tiefoxId
    );
    assert.deepEqual(r, {
        ok: true,
        command: 'setPreset',
        args: {
            hostname: 'sub.example.com',
            url: 'https://sub.example.com/',
            mode: 'strict',
        },
    });
});

const checkAsync = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
};

await checkAsync('tiefox api dispatch routes commands with normalized args', async () => {
    const calls = [];
    const handler = createTieFoxApiHandler({
        getState: args => { calls.push([ 'getState', args ]); return { ready: true }; },
        toggleTrustedSite: args => { calls.push([ 'toggleTrustedSite', args ]); return { trusted: true }; },
        pauseSite: args => { calls.push([ 'pauseSite', args ]); return {}; },
        setPreset: args => { calls.push([ 'setPreset', args ]); return {}; },
        updateFilters: async () => ({ completed: true }),
        getStats: () => ({ blockedCount: 7 }),
    });
    assert.deepEqual(
        await handler({ what: 'getState', tabId: 3 }, tiefoxId),
        { ok: true, result: { ready: true } }
    );
    assert.deepEqual(
        await handler({ what: 'toggleTrustedSite', hostname: 'example.com' }, tiefoxId),
        { ok: true, result: { trusted: true } }
    );
    assert.deepEqual(
        await handler({ what: 'updateFilters' }, tiefoxId),
        { ok: true, result: { completed: true } }
    );
    assert.deepEqual(
        await handler({ what: 'getStats' }, tiefoxId),
        { ok: true, result: { blockedCount: 7 } }
    );
    assert.deepEqual(calls[0], [ 'getState', { tabId: 3 } ]);
    assert.deepEqual(calls[1], [ 'toggleTrustedSite', {
        hostname: 'example.com',
        url: 'https://example.com/',
    } ]);
});

await checkAsync('tiefox api dispatch refuses foreign senders before deps', async () => {
    let called = false;
    const handler = createTieFoxApiHandler({
        getStats: () => { called = true; return {}; },
    });
    const r = await handler(
        { what: 'getStats' },
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    );
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'forbidden-sender');
    assert.equal(called, false);
});

await checkAsync('tiefox api dispatch sanitizes dep failures', async () => {
    const handler = createTieFoxApiHandler({
        pauseSite: () => {
            throw { code: 'site-trusted', message: 'already trusted' };
        },
        getStats: () => { throw new Error('secret internals'); },
    });
    assert.deepEqual(
        await handler(
            { what: 'pauseSite', hostname: 'example.com', action: 'start' },
            tiefoxId
        ),
        { ok: false, error: { code: 'site-trusted', message: 'already trusted' } }
    );
    const r = await handler({ what: 'getStats' }, tiefoxId);
    assert.deepEqual(r, {
        ok: false,
        error: { code: 'internal', message: 'internal error' },
    });
    // A command with no implementation is unavailable, not a crash.
    const bare = createTieFoxApiHandler({});
    assert.equal(
        (await bare({ what: 'getState' }, tiefoxId)).error.code,
        'unavailable'
    );
});


console.log(`\n${passed} checks passed`);
