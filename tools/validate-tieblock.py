#!/usr/bin/env python3
"""Tieblock Origin static validation (web-ext lint equivalent, offline).

Checks the Firefox manifest, referenced files, branding, permissions
the fork features need, and that no Lumo/Chromium-only wiring remains.
Exit code 0 = pass. Run from the repository root.
"""
import json, os, re, sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
errors, warnings = [], []

def check(cond, msg):
    if not cond:
        errors.append(msg)

man = json.load(open(os.path.join(root, 'platform/firefox/manifest.json')))
check(man['name'] == 'Tieblock Origin', 'manifest name is not Tieblock Origin')
check(man['manifest_version'] == 2, 'manifest_version must stay 2')
gecko = man['browser_specific_settings']['gecko']
check(gecko['id'] == 'tieblock-origin@seasea1010.github.io',
      f"unexpected gecko id {gecko['id']}")
check(gecko.get('update_url', '').startswith('https://tiefox.pages.dev/'),
      'update_url must be on tiefox.pages.dev')
for perm in ['alarms', 'dns', 'menus', 'notifications', 'storage',
             'tabs', 'webRequest', 'webRequestBlocking', '<all_urls>']:
    check(perm in man['permissions'], f'missing permission {perm}')
check('externally_connectable' not in man,
      'externally_connectable must not be present (Firefox ignores ids)')

# Referenced files must exist under src/ (copy-common-files layout).
refs = set()
refs.update(man['icons'].values())
refs.update(man['browser_action']['default_icon'].values())
refs.add(man['browser_action']['default_popup'])
refs.add(man['options_ui']['page'])
refs.add(man['background']['page'])
for cs in man['content_scripts']:
    refs.update(p.lstrip('/') for p in cs['js'])
for ref in sorted(refs):
    # Build layout: src/ plus platform/common and platform/firefox
    # files copied into js/ by make-firefox.sh.
    candidates = [os.path.join(root, 'src', ref),
                  os.path.join(root, 'platform/common', os.path.basename(ref)),
                  os.path.join(root, 'platform/firefox', os.path.basename(ref))]
    check(any(os.path.isfile(c) for c in candidates),
          f'manifest references missing file {ref}')

# Brand assets
for f in ['src/img/tieblock.svg', 'src/img/icon_16.png',
          'src/img/icon_16-off.png', 'src/img/icon_32.png',
          'src/img/icon_64.png', 'src/img/icon_128.png']:
    check(os.path.isfile(os.path.join(root, f)), f'missing brand asset {f}')

# No Lumo wiring left in shipped code
for dirpath, _, files in os.walk(os.path.join(root, 'src/js')):
    for fn in files:
        if fn.endswith('.js'):
            text = open(os.path.join(dirpath, fn), encoding='utf-8',
                        errors='ignore').read()
            if re.search(r'\bLumo\b|mnjjemapfbdclbaicbfmiklhjmpmglmj', text):
                errors.append(f'Lumo wiring remains in src/js/{fn}')

# TieFox API surface present and sender-gated
api = open(os.path.join(root, 'src/js/tiefox-api.js')).read()
fork = open(os.path.join(root, 'src/js/seasea-fork.js')).read()
check('onMessageExternal' in api, 'tiefox-api.js lost onMessageExternal')
check('tiefox-companion@seasea1010.github.io' in fork,
      'companion gecko id missing from allowlist')
check('TIEFOX_API_ALLOWED_EXTENSION_IDS' in fork,
      'sender allowlist missing')

# Version consistency
version = open(os.path.join(root, 'dist/version')).read().strip()
check(man['version'] == version,
      f"manifest version {man['version']} != dist/version {version}")

# Locales carry the product name
for loc in ['en', 'ja']:
    msgs = json.load(open(os.path.join(
        root, f'src/_locales/{loc}/messages.json')))
    check(msgs['extName']['message'] == 'Tieblock Origin',
          f'{loc} extName is not Tieblock Origin')

for w in warnings:
    print('WARN', w)
if errors:
    for e in errors:
        print('ERROR', e)
    sys.exit(1)
print('validate-tieblock: all checks passed')
