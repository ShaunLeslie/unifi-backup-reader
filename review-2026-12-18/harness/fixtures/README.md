# Synthetic fixtures and end-to-end check for UniFi Backup Reader

Everything here is fake: RFC 5737 addresses, `02:` MACs, `example.invalid` names and
`fixture-*` secrets. No real backup is needed or used.

## Run

```bash
npm install                      # fflate (fixture zip/gzip) and axe-core (a11y pass)
node generate.js                 # writes out/*.unf, out/synthetic.unifi, out/manifest.json
node e2e.js [path/to/index.html] # default /home/user/unifi-backup-reader/index.html
node probe-layout.js             # horizontal-overflow probe at 1440/1280/1024/768/390 px
node probe-layout-fix.js         # same, with the proposed grid fix injected
```

`e2e.js` needs Playwright with Chromium (`require('playwright')`).

## Files

| Path | What |
|---|---|
| `lib/bson.js` | Hand-written BSON encoder, the Network 10.x `__cmd:"select"` stream and the mongodump `--archive` framing (magic, prelude, metadata, -1 terminators, EOF/CRC namespace headers). Hand-written so fixtures can hold an own `__proto__` key and arbitrary nesting. |
| `lib/containers.js` | gzip, zip, ustar writer, `.unf` AES-128-CBC (zero-padded, plus a UniFi-style trimmed variant), `.unifi` AES-256-CBC with random IV prefix (PKCS#7 padded). |
| `lib/dataset.js` | One fake site with every collection the tabs read. |
| `lib/postgres.js` | Converts the dataset to `postgres_v1` JSONL: renamed tables/fields, `_vt` uuid/jsonb/timestamptz values, `dynamic_part`, legacy references resolved through `config.id_mapping`. |
| `generate.js` | Builds all fixtures and `out/manifest.json` (expected per-collection counts). |
| `e2e.js` | Loads each fixture through `#filepicker`, times parse-to-render, screenshots every tab, compares the *All collections* counts with the manifest, checks XSS probes, reveal/copy/search/TSV/JSON export, runs axe-core. Writes `results/results.json`. |

## Fixtures

| File | Expectation |
|---|---|
| `synthetic-mongo-select.unf` | loads, bson_stream |
| `synthetic-mongo-select-trimmed.unf` | loads (EOCD cut like UniFi's exporter; exercises `repairZip`) |
| `synthetic-mongo-archive.unf` | loads, mongodump_archive |
| `synthetic-postgres.unf` | loads, postgres_v1 |
| `synthetic.unifi` | loads, console metadata in Overview |
| `hostile.unf` | loads; `window.__xss` must stay unset |
| `hostile-postgres.unf` | loads; XSS probe and `__proto__` inside JSONB |
| `hostile-deep-10000.unf` | loads; one 10,000-deep doc (currently dropped silently) |
| `hostile-truncated-60pct.unf`, `hostile-wrong-magic.unf`, `hostile-wrong-magic-db.unf` | readable error, page survives |

To turn this into a CI test, assert on `results/results.json`: every non-`expect:error`
fixture has `state === 'ok'`, empty `countDiffs`, no `pageErrors`, no `requests`, and
`xssFinal === null`.
