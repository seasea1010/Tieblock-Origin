# Tieblock Origin

This is a personal fork of [uBlock Origin](https://github.com/gorhill/uBlock)
by Raymond Hill (gorhill) and contributors, based on upstream master
`eceb1ec` (dev version 1.77.5.101). Fork version: **1.77.5.1103**.

Licensed under the GNU General Public License v3, same as upstream
(see `LICENSE.txt`). All credit for the blocker itself goes upstream;
this fork only adds the features below. It is meant to be installed as
the standard blocker bundled with the TieFox browser, and also
installable on its own in Firefox (Manifest V2, gecko ID
`tieblock-origin@seasea1010.github.io`). It is a fork of uBlock
Origin and is **not affiliated with uBlock Origin or Raymond Hill**.
Standalone updates come from `https://tiefox.pages.dev/tieblock/updates.json`
(the manifest `update_url`), never from upstream.

## Added features

1. **Per-site presets + 10-minute pause** (popup, always visible)
   - *Strict*: blocks 3rd-party scripts and frames on the site, via a
     dedicated dynamic-filtering instance. Your own dynamic rules are
     never rewritten; when advanced-user mode is on they win over the
     preset (including `noop` rules). With advanced-user mode off,
     hostname dynamic rules are not evaluated at all (upstream
     behaviour), so the preset applies on its own; it works either way.
   - A preset or pause set on a hostname also applies to its
     subdomains (same suffix semantics as trusted sites), and a
     subdomain's popup shows that inherited state. Choosing Normal or
     Resume on a subdomain clears the inherited parent entry.
     Presets are only offered on real http(s) pages, never on
     browser-internal or `file://` pages.
   - *Normal*: upstream default behaviour.
   - *Off*: the existing trusted-sites list, same semantics as the
     power button. A strict designation is kept while off, so turning
     a site back on returns it to strict.
   - *Pause 10 min*: the site behaves as trusted for 10 minutes
     (network, cosmetic and scriptlet filtering), then filtering
     resumes automatically. The expiry is stored as an absolute time
     and armed with both a timer and an alarm, so it also ends
     correctly across browser restarts.
   - Display priority: paused > off > strict > normal. Changing a
     preset does not auto-reload the page; the popup flags that a
     reload would apply it.
   - Presets and pauses are included in Settings backup/restore
     (`sitePresets` field; upstream ignores it, and restoring an
     upstream backup clears them).

2. **Japanese sites / YouTube, belt and braces**
   - AdGuard Japanese (JPN-1) and uBlock filters – Annoyances are
     enabled by default.
   - Bundled insurance list `ublock-seasea-youtube`
     (`assets/seasea/youtube.txt`, enabled by default): a thin layer
     of YouTube ad-slot cosmetic filters duplicating upstream on
     purpose, so a stale or broken upstream list does not immediately
     bring the ad slots back. No anti-adblock scriptlet copies, no
     `#player-ads` hiding, no `json-prune` (see the file header).
   - `ublock-filters` and `ublock-quick-fixes` are re-fetched at most
     4 hours after their last successful update, regardless of the
     Expires value they declare, so anti-adblock fixes land quickly.
   - The `assets.json` registry entry is local-only (no remote
     content/CDN URLs), so upstream can never roll the fork's list
     registry back. Consequence: registry changes do **not** reach
     existing profiles through asset updates — this fork assumes a
     fresh install under its own extension ID, where the bundled
     registry is read from the package.
   - Updating the bundled list's content in a new fork build likewise
     does **not** reach existing profiles by itself: the compiled
     filter cache must be invalidated by bumping
     `systemSettings.compiledMagic` in `src/js/background.js` in the
     same build, or the old compiled copy keeps being used.

3. **Filter-list update failures are reported, not swallowed**
   - Fetch failures are classified (`network` / `timeout` / `http` /
     `invalid-content`, with status code) all the way through; a 404
     or a connection failure is no longer counted as success, and
     empty/HTML responses count as failures.
   - At the end of an update cycle, one summary notification reports
     how many filter lists failed (up to 3 names + "and n more").
     Clicking it opens the dashboard's filter-lists tab. The same set
     failing again is reported at most once per 24 hours; a newly
     failing list re-triggers it; a list which updates successfully
     is forgiven. Manual updates always report. A cycle stopped
     mid-way does not report its partial failures. Only final failures
     count (CDN failure followed by origin success, stale copies,
     diff-update failures, unselected lists and filter parse errors
     are not reported).
   - Can be turned off in Settings ("Notify when a filter list fails
     to update", on by default).

4. **TieFox integration API** (external messaging)
   - A fixed command set exposed to exactly one external extension:
     the TieFox companion extension built into the TieFox browser
     (gecko ID `tiefox-companion@seasea1010.github.io`). Firefox
     ignores `externally_connectable.ids`, so the sender ID is
     allowlist-checked in the handler on every message; no web page
     and no other extension can reach the API.
   - Request: `{ what: '<command>', apiVersion?: 1, ...args }`.
     Response: `{ ok: true, result }` or
     `{ ok: false, error: { code, message } }`. Unknown commands,
     unknown fields and ill-typed arguments are rejected.
   - Commands: `getState` (optional `tabId` and/or `url`/`hostname`:
     version, readiness, per-tab blocked/allowed counts, trusted
     state, preset mode and pause expiry), `toggleTrustedSite`
     (`url`/`hostname`, optional boolean `state`; omitted = toggle,
     same semantics as the power button), `pauseSite`
     (`url`/`hostname`, `action: 'start' | 'cancel'`), `setPreset`
     (`url`/`hostname`, `mode: 'strict' | 'normal' | 'off'`),
     `updateFilters` (runs a manual filter-list update cycle -- the
     same as the dashboard's "Update now", failure notification
     included -- and resolves with the updated/failed lists; custom
     list URLs are never returned verbatim), `getStats` (cumulative
     blocked/allowed counts, filter-list counts, auto-update state).
   - Opening the dashboard/logger needs no API: TieFox opens
     `moz-extension://<tieblock id>/dashboard.html` directly.
   - Bundling and update mechanics are described in
     `docs/TIEFOX-INTEGRATION.md`.

## Known limits

- Ads stitched into the video stream itself (SSAI/SSAP) cannot be
  removed by any filter list, including this fork's.
- The strict preset can break sites which need 3rd-party scripts or
  frames; that is what Normal / Pause are for.
- Crowdin imports will drop the fork's custom i18n keys
  (`popupSitePreset*`, `filterUpdateFailure*`,
  `settingsNotifyFilterUpdateFailurePrompt`) from `en`/`ja` unless
  they are re-added afterwards; other locales fall back to English.
- Firefox (MV2) is the target. The Chromium manifest is kept
  consistent (name/version) but is not the shipped product; other
  platform manifests are upstream's.
