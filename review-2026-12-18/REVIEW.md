# UniFi Backup Reader: full review, 2026-12-18

Repo: ShaunLeslie/unifi-backup-reader at `be82f49` (main). Nothing in the repo was modified. This folder is untracked and lives only in this session's container until it is committed.

How this was done: five parallel Opus reviews (parser correctness, security, architecture, synthetic fixtures with a headless Chromium run, product strategy), each writing a detailed report in `reports/`. I then verified the load-bearing claims myself: the supply-chain diff, the hosted-copy drift, the gzip truncation, the fflate CVE, the Settings masking gap, the layout overflow and the two drift bugs in the renderer. Where a finding rests only on an agent's reproduction I say so. Line numbers are `index.html:LINE`.

---

## Verdict

The decoding layer is better than most hobby parsers, the escaping is complete, and the single-file artefact is the right thing to ship. Three things hold the project back, and none of them is "the code is bad":

1. **The hosted copy breaks the product's central promise.** ayetech.au injects a script the repo does not contain and widens the CSP to allow it. The README says nothing is fetched at runtime and tells users how to check. On the hosted copy the check fails.
2. **Every tolerant layer turns damage into silently missing data.** A gzip with three trailing zero bytes decodes to nothing with no error. One corrupt length field ends the parse at document 1 of 201 and the status says "loaded". Nothing in the UI can say "this load is partial".
3. **The single file is the right deliverable and the wrong source format.** 3,590 lines of script with no seams means no tests, no Worker, no CLI, no diff, and hand-kept lists that have already drifted (fields hidden from the UI, counts that disagree with tab contents).

The 100x is not more people viewing backups. That market is a few hundred visits a month. It is turning a once-in-a-crisis viewer into something that runs on every client backup every month: a library with a stable site model, with diff as its first consumer, then audit, documentation report, CLI and an MCP server. The parser is already DOM-free, so the extraction is weeks of evenings, not a rewrite.

---

## 1. Is the single-file format a good format?

As the thing users download: yes, and keep it forever. Offline, auditable, no install, CSP-locked when served with `_headers`.

As the source code: no, and the next feature tips it over. The evidence from `reports/03-architecture.md`:

- 83 percent of the script is UI. The decode, container and load layers total about 607 lines and contain no DOM calls, so they can be cut out cheaply.
- Field knowledge lives in HTML templates with parallel hand-kept lists, and they have drifted. Device `config_network`, `uplink` and `last_uplink` are in the skip list at `index.html:3867` and rendered nowhere, so a device's management IP mode is invisible except in raw JSON. Six Wi-Fi fields render twice. The Firewall badge count omits `firewall_zone` and `predefined_firewall_rule` while the tab renders both. The Services count omits three collections the tab shows.
- 26 hand-written tables, 188 inline `style=""` attributes, 116 copy-pasted yes/no formatters, 98 string-keyed `getCollection` scans, two different secret detectors.
- Adding one collection today means four to six edits across 3,000 lines with nothing checking them against each other.

Target: keep `index.html` as a committed build output. Source moves to `src/core` (decoders, no DOM, runs in browser, Worker and Node), `src/model` (indexes and declarative per-entity field schemas), `src/ui` (one file per tab, shared table and card components, an auto-escaping `html` tag), `vendor/` (fflate and aes-js byte-identical with hashes checked in CI). Migration order, each step shippable:

| Step | What | Effort |
|---|---|---|
| 0 | package.json, editorconfig, CHANGELOG, CONTRIBUTING, SECURITY.md, tag v1.0.0, version string in footer | S |
| 1 | Mechanical extraction with a 60-line concat build; CI asserts the built file is byte-identical to the committed one | S |
| 2 | CI, vendor hash check, tagged releases with SHA-256 and build provenance attestation | S |
| 3 | Split the module along the existing section banners into ES modules; pinned esbuild, no minify | M |
| 4 | Adopt the fixture harness in `harness/` as `test/`; decoder unit tests; Playwright no-network check | M |
| 5 | Separate `decodeBackup` from `render` (`index.html:3047`); replace the identity-keyed WeakMap; add a warnings channel; build indexes once | M |
| 6 | Lazy tabs, lazy details bodies, Clients as a table, debounced indexed search | S to M |
| 7 | `html` auto-escape tag, `matrix()` and `card()` components, declarative schemas, derive counts and exports from them | L |
| 8 | Web Worker decode with WebCrypto AES; `worker-src blob:` in CSP | M |
| 9 | CLI, then diff | M |

What is lost and how to cover it: "edit one file, refresh" is replaced by an `index.dev.html` that loads `src/` as native modules with no build; `git blame` moves to source where it matters; the audit story gets stronger because CI proves the vendor hashes and signs the output instead of asking users to run awk.

---

## 2. Fix now, in order

These are concrete, verified, and mostly small.

**2.1 Hosted copy drift (High, trust).** The served page prepends `<script type="module" async src="https://ayetech.au/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client">` at line 8, Cloudflare appends an inline script before `</body>`, and the served CSP adds that script to `script-src`. The module script body matches the repo. `connect-src 'none'` blocks the bridge's own fetches, same-origin included, but it does not stop navigation or an in-browser agent reading the DOM, and every masked secret sits in plaintext in `data-raw` and `data-pw` attributes (`index.html:3062` to `3067`, `3666`). Fix: exclude the tool's path from the site-wide injection and the Cloudflare rewrites, or serve it from its own origin. Then a hash-based CSP (three inline scripts, hashes are in `reports/02-security.md` C2) so injected scripts fail loudly, and a daily job that compares the served page's hash to the release. Make the README true for what is served.

**2.2 gzip silently truncates (High, data loss).** `tolerantGunzip` (`index.html:2879`) calls `fflate.gunzipSync`, which sizes its output from the ISIZE trailer and does not throw when the trailer is wrong, so the streaming fallback never runs. Reproduced with the bundled library: 3 trailing zero bytes gives 0 bytes, 16 zero bytes (an AES block of padding) gives 0 bytes, a forged ISIZE truncates to the forged size, a corrupted CRC is accepted. Downstream the user sees "no Network app data" or "database is empty or truncated". Fix: always walk the deflate stream, then compare against ISIZE and CRC and surface a warning on mismatch. Handle multi-member gzip while there.

**2.3 Corrupt length ends the parse and the result is shown as complete (High, data loss).** `index.html:2587` and `2625` treat any length larger than the remaining buffer as "truncated final document" and break. The parser agent reproduced one flipped byte in document 2 giving 1 of 201 documents with the status "N collections loaded". Related: an unknown BSON type throws and the whole document is dropped (`2566`, `2591`, `2629`), and if the dropped document is a `__cmd: select` marker the following documents are filed under the previous collection. Resync accepts junk as documents. Fix: a `LoadReport` of warnings, dropped documents, resyncs and early stops threaded through every stage and shown as a banner; only treat as truncation when close to the end; set the current collection to null after a failed select; stronger resync plausibility.

**2.4 Layout overflows at every width (High, UX, one line).** `.main.with-sidebar { grid-template-columns: 1fr 360px }` at `index.html:184` and the `1fr` at `1414`. `1fr` means `minmax(auto, 1fr)`, so the tab bar's intrinsic width forces the column wider and pushes the Backup Summary sidebar and Export JSON off-screen. Reproduced: scrollWidth 1859 at a 1440 px viewport, 1331 at 390 px. It looks fine on a wide monitor, which is probably why it survived. Fix: `minmax(0, 1fr) 360px`, verified in the browser by the e2e agent. See `screenshots/viewport-1440-overview.png`.

**2.5 fflate 0.8.2 has CVE-2026-45820 (Medium, DoS).** Infinite loop in `unzipSync` on a malformed ZIP64 end-of-central-directory record, fixed in 0.8.3. Reachable from any dropped `.unf` through `unzipTolerant` (`index.html:2843`); the `.unf` key is public so anyone can craft one. Fix: bump to 0.8.3 verbatim, update the README hash instructions, and pre-validate the ZIP64 entry count.

**2.6 Port Manager class collision (Medium, UX).** Ports with no profile or PoE get class `empty` (`index.html:4052`, `4054`), which matches the global empty-state rule at `1065`. Rows become tall dashed boxes with the profile text cut to one letter. See `screenshots/crop-portmgr.png`. Fix: rename to `is-empty`.

**2.7 Settings tab masks less than the other tabs (Medium, secrets).** `renderSettings` at `index.html:5450` tests only `password|secret|key|token|shadow`, while `SENSITIVE_RE` at `3106` also covers `^x_`, `psk`, `passphrase`, `community`, `cert`, `private`. Verified by logic: `x_mesh_psk`, SNMP `community` and any `x_*passphrase` in a `setting` document display in clear. Fix: one detector, used everywhere, that also walks nested objects.

**2.8 `__proto__` as a BSON key (Low-Medium, integrity).** `doc[name] = v` at `index.html:2568` replaces that document's prototype. The e2e run showed a Wi-Fi row with a password, guest and hidden flags that do not appear in the Raw tab or the JSON export. No global pollution. Fix: `Object.create(null)` or `defineProperty`.

**2.9 Small but visible.** Reveal-all blanks the dash in rows with no password (`5847`). Search filters cards only and skips every table (`5676`); it also matches hidden raw JSON, so typing a password finds the card that holds it. Load errors vanish after 1.8 s and are hidden entirely under 900 px. Renamed `.unifi` files report every downstream error as "not a recognised UniFi backup format" (`2954` to `2957`). WireGuard public keys are masked as secrets while `x_private_key` is not surfaced. Postgres `config.firewall_rule` is not aliased, so legacy rules may vanish from the Firewall tab on PostgreSQL backups (real table name unverified).

**2.10 README corrections.** There is no Console tab (it is on Overview). Collection names in "How it works" do not match what the views read (`firewall_policy` not `firewallzonepolicy`, `scheduletask` not `schedule_task`, `routing` feeds Networks not Firewall). Backups are read with `file.arrayBuffer()`, not `FileReader`. "`.unif`" is a typo. Slowness is attributed to the BSON parser; measurement says rendering is 97 percent of the time. "Skips anything else gracefully" is not what the BSON decoder does. "Fails loudly on anything it doesn't recognise" is not true for unknown `_vt` types in JSONL.

**2.11 Hygiene.** No SECURITY.md or private reporting channel for a tool that handles credentials. No tags, releases, published hash or version string. No CONTRIBUTING or issue templates, so the first well-meaning bug report may attach a client's backup. Community health is 42 percent. Three pull requests have sat open for weeks to months. No GitHub topics. The README should say plainly that UniFi backup encryption is obfuscation: anyone with the file has every secret in it.

---

## 3. What is good

- Escaping is complete. The security agent classified all 654 template interpolations and found none unsafe; the e2e run fired nine XSS probes across every tab and none executed. The last review commit did its job.
- The bundled fflate and aes-js are byte-identical to the upstream npm sources. The README's audit procedure holds for the repo file.
- Zero outbound requests from the repo file, confirmed in headless Chromium across eleven fixtures. No storage APIs anywhere.
- The BSON type table is complete and byte-correct. The mongodump archive walk matches mongo-tools' layout. The PostgreSQL JSONL reader is strict where it should be and keeps source rows separate from the view.
- `repairZip` rebuilds the end-of-central-directory record UniFi's exporter truncates, in linear time. The inflate-ratio guard rejects forged size claims. The stale-load guard prevents a slow earlier file overwriting a newer one. Per-tab `safeRender` isolates failures. `tsvCell` blocks spreadsheet formula injection. `clearViewer` empties the DOM on reset.
- All three database formats and the `.unifi` container loaded correctly from synthetic fixtures, including the trimmed-EOCD variant and id_mapping resolution on PostgreSQL.
- CSS uses design tokens properly (27 custom properties, 300 uses, 39 raw hex literals), has almost no dead selectors, and has sensible print and responsive rules.

---

## 4. Performance: the README blames the wrong stage

Measured by the architecture agent in headless Chrome with the real `render()` on synthetic data (real documents are fatter, so these are optimistic):

| Clients / devices | render() on main thread | DOM elements | JS heap delta |
|---|---|---|---|
| 1,000 / 50 | 466 ms | 164k | 43 MB |
| 5,000 / 300 | 1.8 s | 890k | 298 MB |
| 15,000 / 800 | 5.7 s | 2.5 M | 831 MB |

Parsing the 15,000-client stream took 172 ms. The HTML produced is about 20 times the size of the source JSON because all 12 tabs render eagerly (`index.html:5645`) and each document is materialised three times (fields, "Every remaining field", "Source document"). Search runs `textContent.toLowerCase()` over every card per keystroke with no debounce.

Fixes in order of value per effort: lazy tabs (about 20 lines), lazy details bodies (the pattern exists for the Raw tab at `5493`), Clients as a table with on-demand detail, a precomputed search index with debounce, and a `Map` index built once instead of 98 `getCollection` scans. Virtualised lists are not needed after that. Decrypt is the other hot path: bundled aes-js runs at about 12 MB/s, so a 100 MB console backup freezes the tab for 8 to 9 seconds in decrypt alone. WebCrypto AES-CBC is roughly 100 times faster and asynchronous; the no-padding case is handled by appending one forged final block (working code in `reports/02-security.md` D2). Both belong in a Worker.

---

## 5. Security posture in one paragraph

The code is solid; the operational trust model is the weak point. No XSS. No outbound requests from the repo file. The static keys are public prior art (Darknetzz, the lnxd gist, EvilBit-Labs/unifi_extract), so publishing them is fine. The weaknesses: the hosted copy is not the audited file (2.1); no CSP at all for the downloaded copy because `_headers` does not apply to `file://`, which a `<meta>` CSP with script hashes fixes; masking is cosmetic because plaintext sits in attributes and collapsed `<pre>` blocks; the Export JSON writes every secret to Downloads with no warning and the clipboard is never cleared; a gzip bomb has no total-size cap; fflate needs a bump. Add SECURITY.md and turn on private vulnerability reporting.

---

## 6. How to 100x it

**Where the market actually is.** UniHosted's closed-source backup explorer reports 542 monthly users and its site-export tool 44. That is the size of the "look inside a backup" audience reaching one vendor by search. More viewers is not the lever.

**What nobody has.** Decryption is commoditised (zhangyoufu at 244 stars, unifi_extract, unifi-reserata, openssl gists). Site export to importable `.unf` is done by UniHosted and unifi_extract. Live-controller tooling needs credentials and a reachable console (Hudu's integration, sirkirby/unifi-mcp at 1.3k stars, the Terraform provider). Nobody turns a backup into a stable, semantic, diffable, redactable model of a site. The backup is the one artefact an MSP or auditor already has for every site, offline, historically, without admin access. The voiced complaint in the wild is "you can't inspect, diff or verify a backup before restoring".

**The bet.** Extract the parser into a zero-dependency library that emits one versioned site model (BSON and PostgreSQL normalised to the same shape, secrets redactable), and ship semantic diff as its first consumer, in the browser and as a CLI. Diff is first because it is the stated need, it converts a one-off visit into a monthly habit, and it is the backbone of the drift pipeline and the MCP server. Everything else is a thin function over the model.

**Roadmap in three horizons** (detail, effort and success metrics in `reports/05-strategy-100x.md`):

- Foundation: library extraction with a normalised model; fixture corpus plus an anonymiser so users can donate backups safely; CI and signed releases with the version and hash in the footer; repo hygiene; Worker.
- Differentiation: backup diff (web and CLI); a security audit with about 30 stable rule IDs and Markdown, JSON and SARIF output (open or WEP/TKIP SSIDs, any-any rules, forwards to 22/445/3389, UPnP, admins without 2FA, guest isolation off, short RADIUS secrets, stale firmware); a one-click as-built site document for MSP handovers; `npx` CLI with `dump`, `diff`, `audit`, `docs`; a dependency-ordered rebuild checklist for migrations.
- Platform: a format specification and JSON Schema so this repo becomes the canonical reference; a read-only MCP server over a folder of backups (unique for MSPs, safe for auditors, and the channel most likely to produce a star inflection); a scheduled drift pipeline that commits redacted YAML and opens a PR with the semantic diff; Hudu and IT Glue exporters; selective replay through the official Integration API for the objects it supports; Protect, Access and Talk read-outs once fixtures exist.

**Explicitly not doing.** Python port, WASM, Home Assistant, editing or repacking backups, Product Hunt.

**Distribution, in order.** GitHub topics, a 20-second demo GIF from an anonymised fixture, badges, a PR to wolffcatskyy/awesome-unifi (this repo is missing from its Backup Tools section). Then search content on ayetech.au for the literal queries people type ("recover UniFi Wi-Fi password from backup", "open .unf file", "compare UniFi backups"). Launch posts only once diff and audit exist, with a technical write-up hook for Hacker News (the format spec and the MongoDB to PostgreSQL move), r/Ubiquiti, r/msp. MCP registries when the server ships.

**Risks to hear.** Ubiquiti format churn is the existential one, and fixtures are the only defence. Trademark: add a "not affiliated with Ubiquiti Inc." notice and consider a neutral package name. The hosted-copy drift is the reputational one; one Reddit comment pointing it out on a tool that displays Wi-Fi keys costs more than every feature earns, so fix it before any launch. Maintainer bandwidth is one person with an MSP, which is exactly why the roadmap is library-first: contributors can add audit rules, fixtures and exporters without touching the UI.

---

## 7. What is in this folder

- `reports/01-parser-correctness.md`: every finding reproduced with a Node harness running the bundled fflate, aes-js and decoder code verbatim; includes the full fixture list a test suite needs.
- `reports/02-security.md`: the interpolation audit, DoS analysis, secret handling, hosted trust model with CSP hashes, WebCrypto replacement code, prioritised fix table.
- `reports/03-architecture.md`: layer map, duplication counts, drift bugs with line numbers, performance measurements, the target layout and migration order.
- `reports/04-e2e-findings.md`: fixture-by-fixture results, pass/fail table, bugs with screenshots, accessibility counts, suggested regression assertions.
- `reports/05-strategy-100x.md`: landscape table with sources, personas, three-horizon roadmap with effort and metrics, distribution plan, risks.
- `harness/fixtures/`: a working synthetic fixture generator (all three database formats, `.unf` and `.unifi`, hostile variants) and a Playwright end-to-end script with its own README. This is the start of a test suite; `npm install && node generate.js && node e2e.js`.
- `harness/parser-tests/`: the Node harness and test scripts behind report 01, plus the controller's gzip reproduction.
- `harness/bench/`: the render and parse benchmarks behind report 03.
- `screenshots/`: the layout overflow at 1440 px and 390 px, the Port Manager collision, a well-rendered Firewall tab, and a load-error state.
