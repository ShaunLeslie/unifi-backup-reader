# 04 — End-to-end findings (synthetic fixtures, headless Chromium)

Harness: `/tmp/claude-0/s/694299808477/scratchpad/fixtures/` (see its README.md). Raw data: `fixtures/results/results.json`.
Screenshots: `fixtures/screenshots/<fixture>/NN-<tab>.png` (full page, 1440x900 viewport, DPR 1).
App line numbers below are index.html lines.

## 1. Fixture-by-fixture

| Fixture | Result | Parse→render (in-page) | Status text | Notes |
|---|---|---|---|---|
| synthetic-mongo-select.unf (Network 10.x select stream) | OK | 115 ms | 39 collections loaded | all 39 collection counts match |
| synthetic-mongo-select-trimmed.unf (EOCD cut like UniFi's exporter) | OK | 119 ms | 39 collections loaded | `repairZip` works |
| synthetic-mongo-archive.unf (mongodump --archive) | OK | 117 ms | 39 collections loaded | counts match; empty collection kept |
| synthetic-postgres.unf (postgres_v1) | OK | 128 ms | 36 tables loaded | counts match; id_mapping resolution works (Wi-Fi rows show "VLAN 10/20/30" from legacy ObjectId refs) |
| synthetic.unifi (AES-256, PKCS#7, tar.gz) | OK | 138 ms | 39 collections loaded | console cards appear on Overview |
| hostile.unf | OK | 115 ms | 40 collections loaded | no XSS; `__proto__` bug (below) |
| hostile-postgres.unf | OK | 146 ms | 36 tables loaded | no XSS, no pollution from JSONB `__proto__` |
| hostile-deep-10000.unf | OK | 126 ms | 39 collections loaded | **1 document silently dropped** |
| hostile-truncated-60pct.unf | error | 59 ms | `error: invalid zip data` | page survives |
| hostile-wrong-magic.unf (48 random bytes) | error | 69 ms | `error: not a recognised UniFi backup format` | page survives |
| hostile-wrong-magic-db.unf (valid layers, non-BSON db) | error | 71 ms | `error: unsupported database format (expected BSON or PostgreSQL JSONL)` | page survives |

Wall time from `setInputFiles` to final status: 112–198 ms. Fixtures are small (8–23 KB), so these timings say nothing about 100 MB real backups; the hot paths for those are the synchronous `parsePlainStream` and the full `innerHTML` render of all 12 tabs at once in `render()` (~index.html 5650).

One generator bug was found and fixed on the way (my `gzip()` was handed a JS string for the JSONL; the reader correctly rejected it with `invalid PostgreSQL JSONL at line 1`). No fixture failure is attributed to the tool.

## 2. Checks: pass/fail

| Check | Result |
|---|---|
| Zero network requests (all 11 fixtures + landing) | PASS — no request other than the file:// document |
| Uncaught exceptions (`pageerror`) | PASS — none |
| Console errors/warnings on successful loads | PASS — none |
| Console errors on bad files | expected `console.error(e)` from `loadFile` (index.html:2962), stacks below |
| XSS probes (9 probes: SSID, network name, `javascript:` hostname, attribute breakout `" onmouseover=`, `</textarea>` in model, setting key, field name, collection name, JSONB) | PASS — `window.__xss` never set after visiting every tab, opening every `<details>`, and dispatching mouseover on every element; 0 handler attributes / injected elements under `#content` |
| Global prototype pollution | PASS — `Object.prototype` untouched |
| Per-document `__proto__` handling | **FAIL** (see bug B2) |
| Deep nesting 200 levels | PASS — renders (Settings card `deep_nesting`) |
| Deep nesting 10,000 levels | **FAIL (silent drop)** (bug B3) |
| 50,000-char string | PASS functionally, poor UX: rendered in full, Clients tab becomes 28,991 px tall |
| Truncated / wrong magic | PASS — readable message, upload view restored. UX issues in B6 |
| Masked secret: rendered text before reveal | PASS — `innerText` has no plaintext |
| Masked secret: DOM before reveal | **plaintext present** in `span.pw[data-pw]`, `div.field[data-raw]`, `span.value[data-raw]`, `span.value[data-display]` and the unopened "Source document" `<pre>` (B4) |
| Click-to-reveal (table) | PASS; second click copies (clipboard = `fixture-pass-1`, toast "Copied") |
| Per-field show/hide | PASS |
| Reveal all / hide all | PASS with a bug: rows with no password lose their "—" (B7); toast counts 13 revealed / 12 hidden |
| Copy button | PASS (clipboard permission granted headless; got `Fixture-Staff`) |
| TSV: Wi-Fi creds, VLAN map, devices, clients | PASS — headers and expected values present, PPSK rows included |
| JSON export (`#dl-json`) | PASS — `synthetic-mongo-select.json`, 39 collections, contains secrets and meta |
| Per-collection download | PASS — `ace.wlanconf.json`, 5 docs |
| Copy tab JSON | PASS |
| Search | partial: filters cards only (B8) |
| a11y (axe-core) | see section 6 |

Console errors captured (all expected, from `loadFile` catch, index.html:2962):
```
Error: invalid zip data
    at Object.kn [as unzipSync] (index.html:1633:32203)
    at unzipTolerant (index.html:2843:23)
    at loadFile (index.html:2959:21)
Error: not a recognised UniFi backup format
    at loadFile (index.html:2956:62)
Error: unsupported database format (expected BSON or PostgreSQL JSONL)
    at decodeDatabase (index.html:2787:11)
    at processInner (index.html:3043:19)
    at async loadFile (index.html:2960:12)
```

## 3. Bugs, ordered by impact

**B1. The viewer overflows horizontally at every width; the Export JSON button is off-screen at 1440 px.**
`document.scrollWidth` after load: 1859 @1440, 1779 @1280, 1739 @1024, 1331 @768, 1331 @390 (landing page is fine). The whole Backup Summary sidebar, including Export JSON, sits right of the viewport and needs horizontal scrolling; on a phone the stat grid and tables are cut off. Cause: `.main.with-sidebar { grid-template-columns: 1fr 360px }` (index.html:184, and `1fr` at :1414). `1fr` is `minmax(auto,1fr)`, so the min-content width of the 12-button `nav.tab-toggle` (designed to scroll, `overflow-x:auto`, :406) forces the column wider. Verified fix: `minmax(0,1fr) 360px` (and `minmax(0,1fr)` in the ≤900 px query) gives scrollWidth 1440 / 390 (`probe-layout-fix.js`). Screenshots: `screenshots/viewport-1440-overview.png`, `screenshots/mobile-390-overview.png`.

**B2. A BSON key named `__proto__` replaces the document's prototype.** `doc[name] = v` (index.html:2568) on a plain `{}`. In `hostile.unf` a Wi-Fi doc with no `x_passphrase` but `__proto__: {x_passphrase, is_guest, hide_ssid}` renders in the Wi-Fi table as "Fixture-ProtoTest · guest · hidden" with password `proto-injected-pass` (data-pw), while the Raw tab, JSON export and "Source document" (all JSON.stringify, own keys only) do not show those values. So the view and the export disagree, and a crafted backup can make the viewer show fields that are not in it. Not global pollution (it is per document). Fix: `Object.create(null)` or `Object.defineProperty` for decoded docs, or skip/rename `__proto__`. The Postgres path is safe (JSON.parse / fromEntries / spread create own keys).

**B3. Documents that fail to decode are dropped without any notice.** The 10,000-deep setting doc hits a RangeError in the recursive `bson()`; `parsePlainStream` catches it and skips the document (index.html:2629; same pattern in `parseArchive` :2591). Raw tab shows `ace.setting: 8 docs` vs 9 written, no console message, no UI warning. Real backups will not nest that deep (Mongo caps at 100), but the same silent `catch` hides any malformed document. Suggest counting skipped docs/bytes and showing "N documents could not be decoded" in the summary.

**B4. "Masked" secrets are only visually masked.** Before any reveal, the plaintext is in attributes (`data-pw` :3666 and the other `.pw` cells, `data-raw`/`data-display` :3067) and in every card's "Source document" `<pre>` (rendered eagerly). Consequences observed: the in-app search for `fixture-pass-2` filters the Wi-Fi tab down to exactly the card holding that password (search runs on `card.textContent`, :5676), and Chrome's Ctrl+F also searches closed `<details>`. Probably acceptable for a local tool, but the README/UX implies masking; worth either documenting or keeping secrets out of the DOM until reveal (look up by index in `CURRENT`).

**B5. Port Manager rows are broken by a CSS class collision.** Ports with no profile get class `empty` (`port-mgr-profile … empty` :4052, `port-mgr-poe … empty` :4054), which also matches the global empty-state rule `.empty { padding:48px 16px; border:1px dashed …; background … }` (:1065). Result: a tall dashed grey box showing "A…" in the Profile column, and every such row is ~3x taller (switch with 26 ports becomes ~2,000 px). Also, a port name next to the "customised" chip is truncated to one letter ("U", "C", "P"), and Network/PoE cells are ellipsised at this card width. Screenshot: `screenshots/crop-portmgr.png` (crop of `synthetic_mongo_select_unf/04-devices.png`). Fix: rename to `is-empty` or scope the global rule to `.tabpanel > .empty`.

**B6. Load errors are hard to see.** The only persistent signal is the small header pill (`#status`), and the toast disappears after 1.8 s (:2461). Under 900 px `.header-status { display:none }` (:1418), so on mobile the error vanishes entirely after the toast. Messages are accurate but low-level ("invalid zip data" for a truncated download; suggest "file looks truncated or is not a .unf"). Screenshot: `screenshots/hostile_truncated_60pct_unf-error.png`.

**B7. "Reveal all" blanks password cells that have no password.** Open/802.1X SSID rows start as `<span class="pw masked" data-pw="">—</span>`; reveal-all sets `textContent = dataset.pw` (:5847) giving an empty cell, and hide-all skips them (`if (pw.dataset.pw …)`), so the "—" never comes back. Hence toast "Revealed 13" then "Hidden 12".

**B8. Search only filters `.entity-card`s** (:5676). Matrix tables (Wi-Fi credentials, DHCP reservations, firewall, services) are never filtered: searching `nas01` leaves all 3 reservation rows; switching to Wi-Fi with the term still set shows 0 cards but all 7 table rows, with no "no matches" message. Search also matches hidden raw JSON/secret attributes (B4).

## 4. Tabs that rendered empty or wrong, and what the parser/views dropped

Raw/All collections counts matched what was written for every loading fixture except `hostile-deep-10000.unf` (B3). What is in the data but never reaches a view:

| Data | Where it goes | Cause |
|---|---|---|
| Postgres `config.firewall_rule` (3 rows) | Raw only; Firewall tab count 12 vs 15 on Mongo, legacy-rule cards 0 | `POSTGRES_TABLE_ALIASES` (:2655) has no `firewall_rule → firewallrule`. **Unverified**: I do not know the real 10.x/11.x table name; if it is `firewall_rule`, legacy rules vanish from the Firewall tab on Postgres backups. |
| Postgres `config.wlan_group` | Raw only | not aliased (and `wlangroup` is not rendered anyway) |
| `wlangroup`, `alert_setting` | fetched in `renderServices` (:5048, :5061) but never rendered | dead code; only in Copy tab JSON |
| `firewallzone`, `firewallzonepolicy`, `schedule_task`, `dhcp_option` (Mongo names used in README / brief) | Raw only | views read `firewall_zone`, `firewall_policy`, `scheduletask`, `dhcpoption`. README:139 names `firewallzonepolicy` and `schedule_task` as feeding the tabs; README is wrong, or real Mongo names differ. |
| Console metadata | Overview tab | README:114 says "the *Console* tab"; there is no Console tab |
| `routing` | Networks tab (static routes matrix) | README:139 says it feeds Firewall |

Tab count badges understate content: Firewall excludes zones (6) and predefined rules (2); Services excludes `dhcpoption`, `hotspot2conf`, SSL inspection, so a backup with only those shows "Services 0" but content inside.

Other rendering observations (not bugs, UX):
- Wi-Fi cards show raw ObjectIds for AP group IDs, User group, RADIUS profile ID; legacy firewall rule cards show raw group IDs (`65f0c0de…`) although the Firewall groups table is on the same page and policies resolve them.
- WireGuard *public* keys are treated as secrets (masked, `data-pw`); `x_private_key` is only in "Every remaining field"/raw.
- 50,000-char note renders unbounded (Clients tab 28,991 px tall).
- No "undefined", "NaN" or "[object Object]" text on any tab of any fixture.

## 5. What renders well

Overview stat grid and UniFi OS console cards (`synthetic_unifi/00-overview.png`); Wi-Fi credential table with PPSK expansion and VLAN resolution; Networks matrix, static DNS, static routes (nexthop, blackhole, interface), port forwards; Firewall zones, zone policies with resolved zone/network/group/port names, NAT, traffic rules/routes, QoS, groups (`synthetic_mongo_select_unf/07-firewall.png`); Services tables (`09-services.png`); Postgres path is visually identical to Mongo except the firewall gap.

## 6. Accessibility (axe-core, whole document)

| Page | serious | moderate | minor |
|---|---|---|---|
| Landing | 1 rule (color-contrast, 6 nodes) | 3 rules (landmark-no-duplicate-main, landmark-unique: two `<main>`; region) | 0 |
| Viewer, Wi-Fi tab | 1 rule (color-contrast, 34 nodes: tab-actions label, bulk buttons, faint text) | 2 rules (heading-order: h3 without h2; region) | 1 (empty-table-header on the copy column) |

A first pass in a state with `<details>` open also flagged `scrollable-region-focusable` (serious) on the raw `<pre>` blocks. Beyond axe: the dropzone is a clickable `div` (`#dropzone`) without role/tabindex, and tab buttons have no `role="tab"`/`aria-selected`.

## 7. Suggested regression assertions (from `results/results.json`)

state ok for loadable fixtures; `countDiffs` empty; `pageErrors` and `requests` empty; `xssFinal` null; `protoProbe.dataPw` must not equal `proto-injected-pass`; viewer `scrollWidth <= clientWidth` at 1440 and 390.
