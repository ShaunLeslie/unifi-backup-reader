# 03 — Architecture and code quality review: UniFi Backup Reader

Scope: `/home/user/unifi-backup-reader` at `be82f49`. All line numbers are `index.html:LINE`. Measurements were taken with the repo's own code: a Node harness that loads the module script and calls the real `TABS[].render` and `parseArchive`, plus a headless Chrome run of an instrumented copy of `index.html` (scripts in `/tmp/claude-0/s/694299808477/scratchpad/bench/`). The repo was not modified.

---

## 0. Verdict up front

**As a deliverable, one HTML file is the right format and the project's best feature. As a source format it is now the main thing holding the project back.**

The single file gives users something rare: an offline, CSP-locked (`_headers`), auditable artefact with no server and no install. Keep that forever.

The problem isn't the file count. The problem is that the file has **no seams**. One 3,590-line module script (2442–6031) mixes binary decoding, UniFi domain knowledge, HTML templating, DOM event handling and export logic, all sharing global mutable state. The result:

- you can't unit-test the decoders without a browser,
- you can't reuse them in a CLI, a Web Worker or a diff tool,
- every new collection or tab means editing three to five far-apart places by hand, and the evidence below shows those places have already drifted apart.

The code itself is not bad. The decode layer is careful and better than most hobby parsers. The UI layer is where nearly all the debt sits, and the UI layer is 83% of the script.

What's done well (credit where due):
- **Defensive container handling.**
  - `repairZip` (2806) rebuilds the EOCD record that UniFi's AES block truncation cuts off, with a linear-time scan.
  - `MAX_INFLATE_RATIO` (2863) and `unzipFilter` (2841) reject forged gzip and zip size claims.
  - `UNF_NEEDED` (2840) inflates only the files the reader uses.
  - `tolerantGunzip` (2874) falls back to streaming.
- **Async correctness.** A stale-load guard (`LOAD_SEQ` and `StaleLoad`, 2919–2920 and 2934–2939) prevents a slow earlier file from overwriting a newer one. Few tools bother.
- **Failure isolation.** Each tab renders through `safeRender` (5636–5642), so one bad collection doesn't blank the page.
- **Lazy raw JSON.** The "All collections" tab only stringifies a collection when its `<details>` is opened (5493–5504), capped at 2,000 docs.
- **Export hygiene.** `tsvCell` (2464) blocks spreadsheet formula injection, and `clearViewer` (2923) removes secrets from the DOM on reset.
- **PostgreSQL decoder is strict where it should be.** Width checks, duplicate-table checks and line-numbered errors (2682–2712). Source rows are kept separately from the UI view, so "Source document" shows the real row (2654, 3098).
- **CSS uses design tokens properly** (section 3).

---

## 1. Internal structure of the module script

### 1.1 Layer map

| Layer | Lines | Size | Notes |
|---|---|---|---|
| Constants (keys, magic) | 2443–2448 | 6 | |
| Helpers (`status`, `toast`, `esc`, `fmt*`) | 2451–2492 | 42 | `status`/`toast` touch the DOM, so the "helpers" layer is not pure |
| BSON decoder `bson()` | 2494–2571 | 78 | Pure. Recursive, bounds-checked |
| mongodump archive and plain BSON stream | 2573–2650 | 78 | Pure. Malformed documents are **silently skipped** (2591, 2629) |
| PostgreSQL JSONL and view aliasing | 2651–2773 | 122 | Pure, apart from the module-level `SOURCE_DOCUMENTS` WeakMap (2654) |
| `decodeDatabase` | 2775–2792 | 18 | Pure |
| Containers and crypto (zip, gzip, tar, AES) | 2794–2915 | 122 | Pure. Depends on window globals `fflate`, `aesjs` |
| Load orchestration (`loadFile`, `loadUnifiOs`, `processInner`) | 2916–3049 | 133 | **Calls `render()` directly** (3047) |
| Render helpers (`getCollection`, `field`, `chip`, `fieldGroup`, `renderAllFields`) | 3051–3140 | 90 | `getCollection` is the only data-access API |
| 12 tab renderers and sub-renderers | 3142–5456 | ~2,315 | **64% of the script** |
| Raw tab and lazy toggle | 5457–5505 | 49 | |
| `TABS` registry, `renderTabActions`, `render`, `switchTab`, `applySearch` | 5506–5679 | 174 | |
| Wiring: drop zone, one 226-line click handler, export | 5680–6030 | ~350 | Click handler is 5770–5995 |

Decode, containers and load come to about 607 lines (17%). Everything else (about 2,980 lines, 83%) is UI.

### 1.2 Largest functions

| Function | Lines | Start |
|---|---|---|
| `renderServices` | 393 | 5044 |
| `renderFirewall` | 325 | 4540 |
| document click handler | 226 | 5770 |
| `renderNetworks` (with nested `renderNetworkCard`) | 169 | 3441 |
| `renderWlanCard` | 147 | 3683 |
| `renderPortDetail` | 140 | 4083 |
| `renderDeviceCard` | 111 | 3851 |
| `renderOverview` | 110 | 3143 |

`renderServices` and `renderFirewall` are not complex. They are long because they are about 18 hand-written tables and card loops laid end to end.

### 1.3 Data flow and global state

`loadFile` → `processInner` → `decodeDatabase` → `render({meta, fname, collections, viewCollections, consoleMeta})` (3047) → sets the global `CURRENT` (3589) → builds the HTML for all tabs at once.

Module-level mutable state:
- `CURRENT` (3052)
- `SEARCH` (3053)
- `LOAD_SEQ` (2919)
- `SOURCE_DOCUMENTS` (2654), keyed on object identity

Event handlers read `CURRENT` directly (5866–5940, 5979–5992, 6005–6020).

There is no model layer. Every renderer re-queries raw collections by string name through `getCollection` (3055). That function copies all the collection Map's values, filters them and flatMaps the documents **on every call**. There are 98 `getCollection(` call sites and 11 `find(x => x._id === …)` linear lookups. Most of those run per card: `siteName` (3073) and `resolveNetwork` (3093) run once or twice per client card, and `portVlans` (3962) and `renderPortManager` (3985) run once per switch port.

This is O(cards × collections). It's tolerable today and it's the reason a simple `Map` index is step one of any refactor.

Parsing and rendering are joined in two places:
1. `processInner` calls `render` (3047).
2. Decoders call DOM-touching `status` through the `step` callback. This one is already parameterised, which is good.

The decode functions themselves contain no DOM calls, so the cut is cheap (section 2.4).

### 1.4 Duplication, quantified

| Pattern | Count | Where |
|---|---|---|
| Hand-written `<table class="cred-table">` matrices | 26 | e.g. 3276, 3321, 3363, 3406, 4350, 4560–4804, 5117–5324 |
| `style="margin-bottom: 20px;"` copied onto each matrix wrapper | 23 | same |
| Inline `style="…"` attributes in JS | 188 | top values: `width: 1%` ×25, `font-size: 12px` ×13, mono-font variants ×28 |
| `field(` calls | 491 | |
| `{ formatter: v => v ? 'on' : 'off' }` | 65 | |
| `{ formatter: v => v ? 'yes' : 'no' }` | 51 | |
| `fmtDate(typeof v === 'number' ? v * 1000 : v)` | 8 | |
| `chip('on','green') : chip('off','red')` status cell | 13 | |
| `row-copy` buttons, each building its own copy string | 25 | |
| "Every remaining field" and `shown` list per card | 7 | 3452, 3685, 3859, 4391, 4452, 4866, 4949 |

How much would a table and card abstraction remove?

- The 26 matrices (each 25–45 lines, roughly 950 lines including `renderFirewall` and `renderServices`) fit one signature: `matrix({ title, rows, columns: [{ label, width, cell, kind: 'mono'|'chip'|'status' }], copyText })`. Each table becomes 8–15 lines, about **350 lines in total including a 40-line helper, so roughly 60% less**. It would also remove all 188 inline styles in favour of 4–5 column classes.
- The cards would shrink less in line count. A declarative schema (`['Fast roaming (802.11r)', 'fast_roaming_enabled', onOff]`) is about the same number of lines as `field(…)` calls. The real win is correctness (next section) and reuse.

**Logic is duplicated too, not just markup:**
- **Port forwards** render twice with different column layouts: Networks tab (`renderPortForwardsMatrix`, 3402) and Firewall tab (4655–4684).
- **The Wi-Fi credentials model** (SSID, password, VLAN, PPSK expansion) is built once for display (`credRows`, 3624–3641). The "copy all creds" handler (5866–5880) rebuilds it independently, with its own VLAN lookup.
- **Secret detection has two rules:**
  - `SENSITIVE_RE` (3106): `^x_`, password, passphrase, psk, cert…
  - `renderSettings` (5450): `includes('password'|'secret'|'key'|'token'|'shadow')`.

  A settings field named `x_foo` is masked in one place and not the other. Any field containing "key" (e.g. `key_rotation`) is masked in Settings only.

### 1.5 Drift: the cost of hand-maintained lists (actual bugs)

Each card keeps a manual `shown` array so the "Every remaining field" catch-all can skip fields already displayed. Comparing each `shown` list with the fields the card actually reads:

- **Fields hidden entirely from the UI.** These are listed in `shown` but rendered nowhere, so they only appear in the raw "Source document" JSON:
  - Device (3859–3868): `config_network` (the device's management IP mode / static IP), `uplink`, `last_uplink`, `tx_bytes-r`, `rx_bytes-r`.
  - WLAN (3685–3700): `authentication_keys`, `authentication_keys_count`, `ft_enabled`, `multi_psk_enabled`. Also `'wpa3_*'`, a glob that is never treated as one.
  - Network (3452–3471): `ipsec_dh_group`, `single_network`, `single_network_lan`, `wan_networkgroup`, `wan_or_vpn_network`.
  - Admin (4452–4457): `push_alert_enabled`, `email_alert_grouping_enabled`, `ui_settings`, `sso_picture`.
  - Legacy firewall rule (4866): `src_address_ipv6_excepted`, `dst_address_ipv6_excepted`, `predefined`.

  `config_network` and `uplink` are exactly what an engineer rebuilding a site wants.
- **Fields rendered twice.** The WLAN card shows `sae_pwe`, `x_radio_resource_management`, `schedule_with_duration`, `radius_nas_id`, `radius_mac_auth_enabled` and `radius_macacl_format` in a group, and again under "Every remaining field", because they're missing from `shown`.
- **Tab badge counts disagree with tab content.** The collection list for a tab exists in three places: the renderer, `TABS[].count` (5507–5542) and `collectTabJSON` (5714–5758).
  - The Firewall count omits `firewall_zone` and `predefined_firewall_rule`, which `renderFirewall` renders (4552). A zones-only backup shows "Firewall 0" above a populated tab.
  - The Services count omits `dhcpoption`, `hotspot2conf` and `ssl_inspection_*`, which are rendered.
- **Fetched but never rendered.** `renderServices` fetches `alert_setting` (5048) and `wlangroup` (5061) and never uses them. They are only in the JSON export.

**How many places to touch to add one collection or tab today:**
1. the renderer,
2. a `TABS` entry with its own hand-written count (5507),
3. `collectTabJSON` (5714),
4. optionally `renderTabActions` (5545) and a new `data-action` branch in the click handler,
5. for PostgreSQL, `POSTGRES_TABLE_ALIASES` (2655) and `fieldAliases` (2737).

That's four to six edits spread over about 3,000 lines, with nothing checking them against each other.

### 1.6 Naming and magic strings

- **UniFi wire names leak everywhere.** About 98 collection-name literals (`'networkconf'`, `'user'` for clients, `'account'` for RADIUS users), field names like `x_passphrase`, `networkgroup` and `'static-route_' + k` (3358), and the Postgres layer aliasing `x_passphrase` back from `passphrase` (2742).

  The Postgres adapter is effectively the start of a model layer, but it translates *towards* the Mongo wire names instead of towards neutral domain names. That's pragmatic (the UI was written against Mongo names), but it means every future format must also pretend to be Mongo.
- **String-keyed actions.** 14 `data-action` strings are dispatched by a chain of `closest()` tests in one handler (5770–5995). There is no action table.
- **Inconsistent catch-all filters.** Some cards exclude `_id` and `site_id` from the catch-all count and others only `_id` (admin, 4496).

### 1.7 Error handling

There are three different policies:
1. **Strict.** PostgreSQL JSONL throws on the first bad line (2690, 2706).
2. **Silently lenient.** BSON streams skip undecodable documents with no counter (2591, 2629). Console JSON files swallow parse errors (3003). The user is never told "37 documents could not be decoded", which matters for a forensic or recovery tool.
3. **Isolated.** Per-tab `safeRender` and `safeCount` (5635–5642).

Recommendation: decoders return `{ collections, warnings[] }`, and the summary card shows the warnings.

### 1.8 DOM as data store

Several actions read the rendered DOM back as data:
- `copy-reservation` rebuilds a record from `td` text (5956–5963).
- `copy-cred` recovers the SSID by splitting `.ssid` textContent on a newline to strip chip text (5950).
- `copy-card` scrapes `.field` attributes (5800–5809).
- `reveal-all` rewrites button `innerHTML` with a regex (5838, 5852).

This works but is fragile. A template whitespace change breaks the copy output silently.

### 1.9 Escaping by convention

`esc(` is called 167 times and I found no unescaped document-field interpolation; the last review commit fixed these. But safety relies on remembering to call `esc` in every template. The hosted CSP allows `script-src 'unsafe-inline'`, so one missed `esc` is an injected inline event handler running on a page full of credentials.

An auto-escaping `html` tagged template, or DOM builders, makes this structural. A build step would also let the CSP use script hashes instead of `'unsafe-inline'` (section 4).

---

## 2. Rendering approach and performance

### 2.1 What happens on load

`render()` (5588) builds the HTML for **all 12 tabs** eagerly into one `#content.innerHTML` assignment (5645–5647). It then runs `querySelectorAll('.entity-card')` over the whole document to inject a "copy all" button into every card (5652–5660).

Switching tabs is cheap: it only toggles classes (5666–5670). All the cost is paid up front, including for tabs the user never opens.

Each document is materialised roughly three times in the DOM:
1. curated `field()` rows,
2. "Every remaining field" (`renderAllFields`, 3107), in a collapsed `<details>` but still built,
3. "Source document" pretty-printed JSON (`detailsRaw`, 3098), in a collapsed `<details>` but still built.

Every field also carries its value twice more as `data-raw` and `data-display` attributes (3062–3066). NAT, traffic and QoS rows embed the whole document again as `data-text=JSON.stringify(doc)` (e.g. 4648). Every switch port renders its full `renderPortDetail` (4083) inside a closed `<details>`.

### 2.2 Measured

Synthetic backup: 40 networks; N clients with about 17 fields; M switches with 26 ports and about 8 fields per port. Real documents are much fatter (real `port_table` entries carry 40+ keys), so these numbers are **optimistic**.

**Node, render-to-string only:**

| Input | Source JSON | HTML produced | Amplification |
|---|---|---|---|
| 5,000 clients / 300 devices | 3.2 MB | 65.9 MB | ~20× |
| 20,000 clients / 1,000 devices | 11.9 MB | 239 MB | ~20× |

**Node, parse vs render.** 15,000 clients / 800 devices as a 7.9 MB BSON stream:
- `parseArchive`: **172 ms**
- render to string: **984 ms**, producing 182 MB of HTML

**Headless Chrome, real `render()` on the real page:**

| Clients / devices | `render()` (sync, main thread) | DOM elements | JS heap delta | Search keystroke (clients tab) |
|---|---|---|---|---|
| 1,000 / 50 | 466 ms | 164k | 43 MB | 7–9 ms |
| 5,000 / 300 | 1,841 ms | 890k | 298 MB | 37–44 ms |
| 15,000 / 800 | 5,743 ms | 2.5 M | 831 MB | 117–302 ms |

The JS heap figure excludes Blink's DOM memory, so real memory use is higher.

Conclusions:
- **The README's diagnosis is wrong for config-heavy backups.** README line 53 says large backups "push the BSON parser into the multi-second range". On these numbers the parser is about 3% of the time and **rendering is about 97%**. The parser does dominate for stats-heavy backups (large `ace_stat` collections that are parsed but never rendered), so both problems exist, but rendering is the one users of large MSP sites will feel. A 2.5M-node DOM and close to 1 GB of heap will crash mobile Safari and older laptops.
- **`applySearch` (5672) is a full scan per keystroke.** It has no debounce, and it runs `card.textContent.toLowerCase()` on every card in the active tab. That textContent includes the hidden catch-all and raw JSON, so each keystroke builds megabytes of strings. It also only filters `.entity-card`, not table rows. Searching a MAC does not filter the DHCP reservations matrix (4350), the Wi-Fi credentials table or any firewall matrix.
- **Search matches on secret values.** Because the raw JSON (`detailsRaw`) contains unmasked secrets, typing a password highlights the card that holds it. Masking is cosmetic (shoulder-surfing protection only). That's acceptable for a local tool, but should be a stated design choice.

### 2.3 What to do (in order of value per effort)

1. **Lazy tabs.** Render a tab on first activation. About 20 lines in `render` and `switchTab`. It removes about 90% of first-load cost for anyone who doesn't open Clients or Devices.
2. **Lazy `<details>` bodies.** The pattern already exists for the raw tab (5493). Apply it to `detailsRaw`, "Every remaining field" and `renderPortDetail`: render a placeholder with `data-lazy="kind:id"` and fill it on `toggle`. This roughly cuts the HTML for Devices and Clients by two thirds.
3. **Clients as a table, not 15k cards.** Show one row per client with an expandable detail rendered on demand. That also fixes search over table rows.
4. **Search index.** Precompute a lowercased haystack per row or card from curated fields, and debounce at about 120 ms. Decide explicitly whether secrets are searchable.
5. **Index the model once.** Build `byName: Map<string, doc[]>` and `byId: Map<string, doc>` once. This removes the O(cards × collections) `getCollection` and `find` cost.

**Virtualised lists are not needed** after steps 1–4. Variable-height cards make virtualisation painful, and a 15k-row plain table with lazy detail is about 100k cells, which browsers handle. Reconsider only if 50k-client controllers become a target.

### 2.4 Web Worker feasibility

The function boundaries are already almost right. `decrypt`, `decryptUnifi`, `unzipTolerant`, `tolerantGunzip`, `tarEntries`, `bson`, `parseArchive`, `parsePostgresJsonl`, `postgresViewCollections` and `decodeDatabase` contain no DOM access. `loadUnifiOs` and `processInner` only touch the DOM through the injected `step` callback and the final `render` call.

The work is:
1. Extract `decodeBackup(bytes, filename, onProgress) → BackupData` and stop calling `render` from it.
2. Replace the `SOURCE_DOCUMENTS` WeakMap (2654). Identity-keyed WeakMaps don't survive `postMessage`, so store source rows as a parallel array on the view collection.
3. Give the worker its own copy of fflate and aes-js. It can't see window globals; use `importScripts`-free inlining of the same verbatim vendor blocks.
4. Create the worker from a Blob URL of an inline `<script type="text/plain">`.
5. **CSP.** `_headers` has `default-src 'none'` and no `worker-src`, so a blob worker is blocked on the hosted site. Add `worker-src blob:`. Keep a main-thread fallback for odd `file://` contexts.
6. Transfer the input `ArrayBuffer`. The result clones back via structured clone; Maps, Sets and Dates are cloneable. Clone cost is real (a few hundred ms for big backups) but it doesn't block input.

Effort is **M**, once the decode/render split (step 5 in section 4) exists. Without that split it is fiddly surgery.

---

## 3. CSS (lines 14–1436, about 1,423 lines)

- **Tokens: good.**
  - 27 custom properties in `:root` (15–43) covering colours, shadows, radii and three font stacks.
  - 300 `var(--…)` uses, and only 39 raw hex literals (21 of them `#fff`).
  - One redundancy: `--coral` equals `--brand` (`#f06449`).
- **Dead selectors: very few.** 126 class selectors are defined. Only `.section-title.with-count` (207) and `.cred-table-empty` (948) are never used. Every other class is referenced from the JS or HTML. The CSS is not where the bloat is.
- **The real CSS problem is in the JS.** 188 inline `style=""` attributes in templates bypass the stylesheet: column widths, monospace cells, `margin-bottom:20px` on every matrix. Theming, dark mode or a density toggle can't reach them. A `matrix()` helper with column kinds (`mono`, `num`, `actions`) and 5 utility classes removes all of them.
- **Responsiveness: present.**
  - Breakpoints at 600, 900 and 1400 px (76, 133, 544, 559, 850, 1313, 1412).
  - The port manager collapses to labelled cells via `data-label`.
- **Print: present and sensible** (1426–1435). It shows all tab panels, hides chrome and avoids breaking inside cards. With the current eager DOM, printing a large site produces thousands of pages; lazy rendering makes print "print what's rendered", which is better anyway.
- **Dark mode: absent.** There is no `prefers-color-scheme`. Because the colours are tokenised, a dark theme is about 30 lines of token overrides **once the inline styles are gone**. Until then it will look broken wherever inline colours are used.
- **Accessibility.**
  - 5 `aria-`/`role` attributes in the static body and **zero** in generated UI.
  - Tabs are plain buttons in a `<nav>`, with no `role="tablist"` and no `aria-selected`.
  - Clickable `.stat` divs (3239) and value spans that copy on click are not keyboard-reachable.
  - Copy feedback is visual-only. The toast has no `aria-live`.
- **Fonts.** About 190 KB of base64 woff2 across three families (10–12). That's a third of the file's weight spent on fonts. Two families (display and body) would do, or system UI fonts plus JetBrains Mono. This is a taste call, but it's the single biggest size lever.

---

## 4. The single-file question

### 4.1 Honest trade-offs

| Goal | Single source file | Modular source with single-file build |
|---|---|---|
| Portable, offline artefact | ✓ | ✓ (identical output) |
| User audit | ✓ manual, via README procedure | ✓✓ CI can *prove* vendor hashes, publish SHA-256 and build provenance, and run a no-network test |
| Easy contribution | ✓ for trivial edits; ✗ for anything structural (3.5k-line scroll, unreadable diffs over 32–74 KB lines at 10–12, 1442, 1633) | ✓ small files, normal PR diffs; needs Node *only to build*, not to develop (see 4.4) |
| Correctness | ✗ no tests possible without a browser; drift bugs above | ✓ unit tests on decoders and model; e2e on the artefact |
| Room to grow (more formats, Protect/Access, CLI, diff) | ✗ every addition lands in the same scope | ✓ `core` reused by CLI, worker and tests |
| `git blame` on the shipped file | ✓ | ✗ on the artefact; ✓ on source (where it matters) |
| Zero toolchain | ✓ | ✗ needs Node and one pinned devDependency (esbuild), or a 60-line string-concat script for the first phase |

Verdict: at about 3.6k lines of app code, a one-person project can still hold this in one file. **The next feature** (another app's backup, a diff view, a CLI) **will tip it over.** The audit story actually gets *stronger* with a build, because "verify by hand with awk" becomes "CI verifies on every commit and signs the output".

### 4.2 Target layout

```
unifi-backup-reader/
├─ index.html                  # BUILT artefact, committed (keeps current URLs, Cloudflare deploy, "download this file" UX)
├─ package.json                # private:true, "type":"module", scripts: build, test, e2e, check; devDeps pinned exactly
├─ package-lock.json
├─ scripts/
│  ├─ build.mjs                # deterministic: template + fonts + vendor (verbatim) + esbuild(app) → index.html; prints sha256
│  └─ verify-vendor.mjs        # fetches npm tarballs for pinned versions, compares sha256 with vendor/SHA256SUMS
├─ vendor/
│  ├─ fflate-0.8.2.umd.js      # byte-identical to npm tarball
│  ├─ aes-js-3.1.2.js
│  └─ SHA256SUMS
├─ src/
│  ├─ index.template.html      # <!--@FONTS--> <!--@CSS--> <!--@BODY--> <!--@VENDOR--> <!--@APP--> <!--@VERSION-->
│  ├─ assets/{outfit,jakarta,jetbrains}.woff2, logo.webp
│  ├─ core/                    # NO DOM. Runs in browser, worker and Node ≥18.
│  │  ├─ vendor.js             # export { fflate, aesjs } – browser: globalThis; Node: npm import (build plugin swaps it)
│  │  ├─ sniff.js              # isZip/isGzip/isTar, format detection
│  │  ├─ crypto.js             # decryptUnf, decryptUnifiOs (keys/IVs here)
│  │  ├─ containers.js         # repairZip, unzipTolerant, tolerantGunzip, tarEntries, MAX_INFLATE_RATIO
│  │  ├─ bson.js               # bson()
│  │  ├─ mongo-archive.js      # parseArchive, parsePlainStream (+ warnings[])
│  │  ├─ postgres.js           # parsePostgresJsonl, postgresViewCollections (source rows kept explicitly, no WeakMap)
│  │  ├─ unifi-os.js           # console tar walk → consoleMeta + network entries
│  │  └─ decode.js             # decodeBackup(bytes, name, {onProgress}) → { meta, collections, views, consoleMeta, warnings }
│  ├─ model/
│  │  ├─ index.js              # buildModel(decoded): byName, byId, sites, resolveNetwork(), siteName()…
│  │  ├─ secrets.js            # ONE isSecretKey()
│  │  └─ schema/               # declarative field groups per entity: [label, key|fn, format, {secret}]
│  │     ├─ network.js  wlan.js  device.js  port.js  client.js  admin.js  firewall.js  services.js …
│  ├─ ui/
│  │  ├─ html.js               # tagged template with auto-escape; raw() opt-out
│  │  ├─ components/{field,chip,card,matrix,details-lazy}.js
│  │  ├─ tabs/{overview,sites,networks,wlans,devices,clients,admins,firewall,portconf,services,settings,raw}.js
│  │  │                         # each: export default { id, label, collections:[…], count(m), render(m), toJSON(m), actions }
│  │  ├─ tabs/index.js         # registry; count/export derived from `collections`
│  │  ├─ actions.js            # { 'copy-row': fn, 'reveal-all': fn, … } + one delegating listener
│  │  ├─ search.js
│  │  ├─ styles.css
│  │  ├─ body.html
│  │  └─ main.js               # wires file input → (worker|inline) decodeBackup → buildModel → UI
│  └─ worker/decode.worker.js   # thin: onmessage → decodeBackup → postMessage
├─ bin/unifi-backup-reader.mjs # CLI over core+model: dump --json|--md, secrets, diff a b
├─ test/
│  ├─ fixtures/make.mjs        # generates synthetic .unf/.unifi/mongodump/bson/postgres from JSON seeds (encrypt with known keys)
│  ├─ core/*.test.js           # node:test (zero-dep) or vitest
│  ├─ model/*.test.js          # schema coverage: every key appears in a group or the catch-all exactly once
│  └─ e2e/no-network.spec.js   # Playwright: load index.html, drop fixtures, assert tabs render and ZERO requests
├─ index.dev.html              # loads src/ui/main.js as native ES modules — no build for day-to-day dev
├─ .github/workflows/ci.yml    # test → build → `git diff --exit-code index.html` → verify-vendor → e2e
├─ .github/workflows/release.yml # on tag: build, sha256, attest-build-provenance, attach index.html to Release
├─ .github/ISSUE_TEMPLATE/{bug,format-support}.yml, PULL_REQUEST_TEMPLATE.md
├─ .editorconfig  .gitattributes (index.html linguist-generated -diff)  CHANGELOG.md  CONTRIBUTING.md  SECURITY.md
```

Key design points:
- **Vendor stays verbatim.** esbuild bundles only `src/`. `vendor.js` is swapped to `globalThis.fflate` and `globalThis.aesjs` for the browser build. The README audit ("each library is its own `<script>` block, byte-identical to npm") still holds, and CI checks it in `verify-vendor.mjs`.
- **No minification.** Use `minify: false` and `legalComments: 'inline'`, so the artefact stays readable and reviewable. Use a pinned esbuild version and a lockfile; output is deterministic (no timestamps; version comes from `package.json` plus the git short SHA).
- **The build emits CSP script hashes** into `_headers` and a `<meta http-equiv="Content-Security-Policy">` in the file itself. That removes `'unsafe-inline'` on the hosted site and protects `file://` users too, which `_headers` can't do today. This is a real security gain that only a build step makes practical.
- **The schema is the "100×" lever.** Field knowledge (label, key, formatter, secret, group) moves out of HTML templates into data. Then:
  - card rendering,
  - the catch-all exclusion list (derived automatically, which removes section 1.5's drift),
  - markdown and CSV export,
  - the CLI,
  - backup-to-backup diff,
  - "audit findings" (no 2FA on a super admin, WPA2 on a guest SSID, open port forwards)

  all read the same source. A test can then assert that every key in a fixture document is shown exactly once.

### 4.3 Migration order (incremental, artefact shippable after every step)

| # | Step | Effort | Why this order |
|---|---|---|---|
| 0 | Add `package.json`, `.editorconfig`, `.gitattributes`, CHANGELOG, CONTRIBUTING; tag `v1.0.0`; add a version string in the footer | S | Gives releases something to point at |
| 1 | **Mechanical extraction with byte-identical output.** Move fonts, logo, CSS, body, vendor and the module script into files unchanged. Write `scripts/build.mjs` as a ~60-line string template, no esbuild yet. CI asserts `cmp build/index.html index.html` | S | Zero behaviour change, *provable*. Makes diffs readable immediately |
| 2 | CI: build check, vendor hash verification, Release workflow with SHA-256 and `actions/attest-build-provenance` | S | Locks in the audit story before any code moves |
| 3 | Split the module script into ES modules along the **existing section banners** (2451, 2494, 2573, 2651, 2794, 2916, 3051, …). Introduce pinned esbuild. Add `index.dev.html` | M | Mechanical; the banners already mark the seams |
| 4 | Synthetic fixture generator plus decoder unit tests (.unf incl. truncated EOCD, .unifi gzip+tar and plain tar, mongodump archive, BSON stream, postgres_v1, malformed inputs). Playwright no-network e2e | M | Safety net before behavioural refactors. Automates the README's manual audit |
| 5 | Separate `decodeBackup` from `render` (3047). Replace the `SOURCE_DOCUMENTS` WeakMap. Add warnings for skipped BSON docs. Add `buildModel` with `Map` indexes in place of `getCollection`/`find` | M | Creates the core/UI seam. Unblocks worker and CLI |
| 6 | Lazy tabs, lazy `<details>` bodies, debounced indexed search, Clients as a table | S–M | Biggest user-visible win (section 2.2); small diff once step 5 exists |
| 7 | `html` auto-escape tag, `matrix()` and `card()` components, declarative schemas, tab registry, action map. Migrate one tab at a time (Firewall and Services first: 718 lines) | L | The bulk of the debt; incremental per tab |
| 8 | Web Worker decode (CSP `worker-src blob:`, main-thread fallback) | M | Needs step 5 |
| 9 | CLI (`npx unifi-backup-reader dump backup.unf --md`), then `diff` | M | Needs steps 5 and 7. Opens MSP/automation use |
| 10 | Optional: dark mode (after inline styles are gone), font diet, a11y pass (`tablist`, keyboard copy, `aria-live`) | S each | |

### 4.4 What is lost, and mitigations

- **"Edit one file, refresh."**
  - Mitigation: `index.dev.html` loads `src/` as native ES modules, so day-to-day work needs only `python3 -m http.server` and no build.
  - Contributors who never run Node can still send PRs; CI builds the artefact and tells them if `index.html` is stale.
- **`git blame` on the shipped file.**
  - Mitigation: blame happens on `src/`, which is where meaning lives.
  - Mark `index.html` `linguist-generated -diff` so artefact churn doesn't drown reviews.
- **Zero toolchain or supply chain.**
  - Mitigation: exactly one devDependency for the browser build (esbuild, pinned, lockfile). Playwright is test-only.
  - esbuild contributes no runtime code beyond module glue, and the unminified output can be reviewed.
  - Step 1's build uses no dependencies at all.
- **Commit the artefact or release only?** Commit it. The hosted Cloudflare deploy (`wrangler.jsonc`, `.assetsignore`) and the "download index.html" use case both depend on it being in the tree. CI enforcing "built output equals committed output" removes the drift risk.

---

## 5. Developer experience and project hygiene

Missing, in priority order:

1. **Tests and CI.** There are none of either. This matters most: the decoders handle hostile binary input and the project's whole claim is correctness and privacy. Even 10 fixture tests plus the no-network e2e would catch regressions like the ones fixed in `cf8acc2`, whose message is "Fix .unf loading…".
2. **Version and release process.** The UI has no version string. There are no tags, no Releases, no CHANGELOG. Users of a downloaded copy can't tell if it's stale, and an auditor can't pin "the file I verified". Add SHA-256 per release.
3. **Readable diffs.** Lines 10–12, 1442 and 1633 are 32–74 KB each. The bundling commit `c160ddd` shows +970 lines in `index.html`. Every PR review means scrolling past base64. Step 1 alone fixes this.
4. **`package.json` and lockfile.** Needed for reproducible builds and Dependabot on dev tools.
5. **CONTRIBUTING.md**, including "never attach a real backup; here's how to make a synthetic fixture". `.gitignore` already blocks `*.unf`, which is good. Add a **SECURITY.md** too: this tool handles credentials, so give a private reporting channel.
6. **Issue templates.** A "new backup format / version" template asking for `format`, `version` and file listing, but *not* the file, would turn user reports into fixtures.
7. **`.editorconfig` and a lint/format config.** ESLint is cheap. It would have flagged the unused `alertSetting` and `wlanGroups` (5048, 5061).
8. **Small README inaccuracies:**
   - It says backups are read with `FileReader`; the code uses `file.arrayBuffer()` (2941).
   - "`.unif` files" (README line 53) is a typo.
   - It attributes slowness to the BSON parser; section 2.2 shows rendering dominates.

---

## 6. The three biggest structural problems (summary)

1. **Eager, ~20× amplified rendering.**
   - All 12 tabs are built at load (5645).
   - Every document appears three times in the DOM (fields, catch-all, raw JSON), and every value is repeated in attributes.
   - Measured cost: 5.7 s and 2.5M DOM nodes for 15k clients and 800 switches, against 172 ms to parse.
   - Search scans the full card text per keystroke and ignores tables.
2. **UniFi domain knowledge is encoded as HTML templates, with hand-maintained parallel lists.**
   - Per-card `shown` lists and per-tab collection lists exist two or three times each.
   - They have already drifted: device `config_network`, `uplink` and `last_uplink` are hidden from the UI; 6 WLAN fields render twice; Firewall and Services badge counts don't match their content; two collections are fetched and dropped; port forwards appear in two tabs with different layouts.
   - In the markup: 26 hand-written tables, 188 inline styles, 116 inline boolean formatters.
3. **No seams between decode, model and UI.**
   - `processInner` calls `render` (3047).
   - Global `CURRENT`, `SEARCH` and `LOAD_SEQ`.
   - There is no model or index, only 98 string-keyed `getCollection` scans.
   - Actions read data back out of the DOM (5950, 5959).
   - Two secret-detection rules (3106, 5450).
   - Consequence: no unit tests, no worker, no CLI, no diff, without first cutting the script apart. The decoders are already nearly pure, so the cut is cheap. Do it first.
