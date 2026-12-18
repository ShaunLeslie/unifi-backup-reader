# 01 — Decoding pipeline: correctness and robustness audit

Scope: decrypt → container (zip / gzip / tar) → BSON / mongodump archive / `__cmd` stream → PostgreSQL JSONL → top-level load.
Method: close reading of `index.html` plus a Node 22 harness that loads the **bundled** fflate 0.8.2 and aes-js blocks and the app's own decoder functions verbatim from `index.html` (lines 1633, 1636-2439, 2443-2919) and feeds them hand-built inputs. Harness and test scripts: `/tmp/claude-0/s/694299808477/scratchpad/h/` (`load.js`, `enc.js`, `t1.js`…`t11.js`). Every "observed" result below was actually reproduced unless marked *(code reading)*.

## Verdict

The happy path is sound: the BSON type table is complete and byte-correct (all of 0x01-0x13, 0x7F, 0xFF, including the timestamp low/high word order), the mongodump archive walk matches mongo-tools' layout (prelude, metadata docs, `0xFFFFFFFF` terminators, interleaved `{db, collection, EOF, CRC}` namespace headers), length checks inside `bson()` are tight, and the PostgreSQL JSONL reader validates structure carefully. The weakness is systemic, not local: **every "tolerant" layer converts damage into silently missing data**, and there is no channel at all for telling the user "this is partial". gzip trusts the ISIZE trailer and truncates without an error, the stream parsers stop at the first corrupt length and report success, unparseable documents are dropped (and in the `__cmd` stream this re-routes later documents into the wrong collection), and neither zip nor gzip CRCs are checked. For a tool whose job is "show me exactly what is in my backup", silent partial output is the worst failure mode, and it is currently the default one.

---

## Findings (ranked)

### S1 — Data-corrupting / silently partial

**S1-1. `tolerantGunzip` silently truncates output when the gzip ISIZE trailer is wrong; the "tolerant" fallback never runs.**
`index.html:2879-2880` calls `fflate.gunzipSync(buf)` whenever the trailer's claimed size is ≤ 1100× input. fflate preallocates `new u8(ISIZE)` and, because the buffer was supplied, does not grow it: it returns `buf.subarray(0, bt)` clamped to the claimed size and **does not throw**. So the `catch` → `gunzipStreaming` fallback at `index.html:2881-2883` (the whole point of "tolerant") is only reached for errors that fflate actually throws.
Observed (300 KB payload):
- 1 trailing zero byte after the gzip member → 1,171 bytes returned, no error.
- 2 trailing zeros → 4 bytes. 3+ trailing zeros → **0 bytes**, no error.
- ISIZE byte flipped smaller → 196,672 of 200,000 bytes, no error.
- Full `.unifi` round trip with zero padding to the AES block (openssl `-nopad` style) through `decryptUnifi` + `tolerantGunzip` → **0 bytes**, no error. Downstream this surfaces as "this UniFi OS backup contains no Network app data" (`index.html:3013`) or "database is empty or truncated" (`index.html:2783`) — both misleading.
(PKCS7 padding of 1-16 bytes happened to work in tests because `0x01010101`-style trailers are large; that is luck, not design.)
Expected: decode by walking the deflate stream (`gunzipStreaming` / `fflate.Gunzip`) always, then compare against ISIZE and CRC and surface a warning on mismatch. Never let a trailer size an output buffer.

**S1-2. Any corrupt length field mid-stream ends parsing and the result is shown as complete.**
`index.html:2586-2587` (archive) and `index.html:2624-2625` (`__cmd` stream): while `aligned`, a length larger than the remaining buffer is assumed to be "truncated final document" and the loop `break`s. Any corruption whose first 4 bytes read as a large int (one flipped high bit, 4 bytes of `0x07`, any random garbage) hits this branch.
Observed: stream of `select` + 200 docs with one flipped byte in the length of doc 2 → **1 document** returned, no error; 4 junk bytes after doc 1 → 1 of 201 docs; same in the mongodump archive (`archive garbage block` test). The status line then says "N collections loaded" (`index.html:3048`) as if complete.
Expected: only treat it as truncation if `pos + 4 + slack >= byteLength`; otherwise fall into resync. And whatever path is taken, record bytes skipped / documents dropped / "stopped early at offset X" and show it.

**S1-3. Documents that fail to parse are dropped silently, and in the `__cmd` stream this misfiles every following document.**
`index.html:2566` throws on any unknown type byte (so the README claim that it "skips anything else gracefully" is not what happens: the whole top-level document is discarded). The throw propagates out of any nesting depth and is swallowed by `catch { pos += len }` at `index.html:2591` / `index.html:2629`. Same for stack overflow on deep nesting (observed `RangeError` at 20,000 levels; also swallowed).
Worse in `parsePlainStream`: if the dropped document is a `{__cmd:"select"}` marker, `currentCol` stays on the previous collection (`index.html:2634-2636`).
Observed: `select wlanconf, w1, select networkconf (with one unknown-type field), n1, n2` → `ace.wlanconf: 3 docs` (n1, n2 filed under Wi-Fi), `networkconf` absent. No message.
Note the stream framing itself is fine (length-prefixed, so no desync); the loss is the document, plus mis-routing.
Expected: on unknown type inside a document, either store `{$unknownType: 0xNN, $raw: hex}` and stop that document only, or drop with a counted warning; on a failed `select` marker, set `currentCol = null` (or a quarantine collection) rather than keep the previous one.

**S1-4. Byte-wise resync accepts junk as documents and lets a false candidate swallow valid ones.**
`index.html:2584-2591` / `2623-2629`. After misalignment the scanner accepts any offset where `5 ≤ len ≤ remaining` and `buf[pos+len-1] === 0`. Two consequences, both observed:
- a junk region that happens to parse (e.g. bytes `0b 00 00 00 0a 7a 00 00 …`) is inserted as a real document `{"z": null}` into the current collection;
- a candidate that passes the cheap check but then fails `bson()` advances `pos += len` (`catch` branch), skipping over **valid** documents inside that span: with candidate lengths 17 and 34, docs `b` / `b,c` vanished.
Expected: in the `catch`, advance by 1 byte when not aligned; require a stronger plausibility test before accepting a resync candidate (first byte a valid type, element name ASCII-printable, at least two consecutive docs parse); count and report resyncs.

**S1-5. Multi-member gzip: only the first member is returned.**
`index.html:2880` and `index.html:2864-2873`. Both `fflate.gunzipSync` and the `fflate.Gunzip` stream in 0.8.2 stop after member 1. Observed: two concatenated 5,000-byte members → 5,000 bytes from both paths, no error. Not known to occur in UniFi output today, but `cat a.gz b.gz` is valid gzip and tools (pigz, some backup rotators) produce it.
Expected: loop members until input is consumed (or warn on non-empty trailing data that starts with `1f 8b`).

**S1-6. No integrity checks anywhere (gzip CRC32, zip CRC32, archive CRC, tar checksum).**
Observed: gzip with corrupted CRC → returned with no error; deflate body byte flipped → 199,400 bytes returned with no error; zip stored entry `version` edited from `9.0.1` to `8.0.1` → returned as `8.0.1`. Tar header checksum (offset 148) is never read (`index.html:2887-2914`, code reading). mongodump `CRC` in namespace headers ignored (`index.html:2597-2601`).
Expected: compute CRC32 (fflate exports `crc`) for gzip and zip entries; verify tar header checksum; on mismatch keep going but flag the load as "integrity check failed".

**S1-7. PAX long paths are lost; tar member truncation is silent.**
`index.html:2899-2909`. Typeflag `x`/`g` headers are skipped without reading `path=`/`size=`. Observed with GNU tar `--format=pax` and a 150-char path: entry name returned as the truncated 100-char ustar name (`backup/network/ddd…ddd`, missing `/x.json`). Also typeflag `K` (GNU long *link* name) consumes a pending `L` long name because `longName = null` runs for every non-`L` header (`index.html:2906-2907`), so `L, K, file` yields the short name. A member whose data runs past EOF is returned as a shorter `subarray` with no error (`index.html:2909`, code reading). Current UniFi paths are short, so impact today is low, but the README claims a tar implementation.
Expected: parse PAX `path`, `size`, `linkpath`; only clear `longName` when consumed by a regular/dir entry; error or warn when `pos + size > byteLength`.

**S1-8. Wrong value rendering for some BSON types (silent).**
- int64 (`0x12`, `index.html:2562`) and datetime (`0x09`, `index.html:2554`) use `hi * 2^32 + lo`: observed `2^53+1` → `9007199254740992`. Use `getBigInt64` and keep a BigInt (or string) when `!Number.isSafeInteger`.
- decimal128 (`0x13`, `index.html:2564`) is returned as a hex string: `Decimal128("1.5")` displays as `"0f000000000000000000000000003e30"`. Either decode it or wrap as `{$numberDecimalRaw: hex}` so it is not mistaken for a value.
- JavaScript code (0x0D) and symbol (0x0E) become indistinguishable plain strings; code_w_scope (0x0F) becomes the literal `'<code>'`; MinKey/MaxKey become `null` (`index.html:2531, 2558, 2565`). Lossy in the JSON export, which claims to show what is in the backup. Low likelihood in UniFi data.
- Out-of-range datetimes become `Invalid Date` → `null` in JSON export (observed for 2^62 ms).

**S1-9. PostgreSQL view: rows without an `id` column get `_id: undefined`, overwriting any `_id` from `dynamic_part`.**
`index.html:2760`: `{ ...dynamic, ...columns, _id: columns.id }` always writes `_id`. Observed: table `thing(name, dynamic_part={"_id":"legacy"})` → view doc `{"name":"n"}` (the `_id` is gone). Use `_id: columns.id ?? dynamic?._id`.

### S2 — Crashes or misleading messages

**S2-1. Renamed `.unifi` files: every downstream error is replaced by "not a recognised UniFi backup format".**
`index.html:2954-2957`. When the name does not match `.unifi` / `unifi_os_backup_*` and the `.unf` decrypt does not yield a zip, the whole `loadUnifiOs` → `processInner` → `render` chain runs inside a catch that rewrites every error. A correctly decrypted console backup that fails later (unsupported `postgres_v2`, a JSONL validation failure at line N, "no Network app data", or a render bug) is reported as an unrecognised file. Expected: only map errors raised before "decrypted data is gzip/tar" succeeded; rethrow everything after.

**S2-2. Raw `RangeError` from `DataView` on short or ragged buffers.**
`index.html:2584` reads `getInt32(pos)` while `pos < byteLength`, so 1-3 trailing bytes after a mongodump archive (observed with 2 extra bytes) or a misaligned scan reaching the last 3 bytes throws `RangeError: Offset is outside the bounds of the DataView`, shown to the user verbatim. `parseArchive` on a <4-byte buffer also throws this at `index.html:2576` (only reachable directly; `decodeDatabase` guards with `length < 5`). Loop condition should be `pos + 4 <= byteLength` as in `parsePlainStream` (`index.html:2622`).

**S2-3. Format sniffing in `decodeDatabase` can misroute a BSON stream to the JSONL parser.**
`index.html:2777-2779`: after skipping bytes 9/10/13/32 it treats a leading `0x7B` as JSON. For a `__cmd` stream the first byte is the low byte of the first document's length. Observed: a `select` doc for an 83-character collection name is exactly 0x7B bytes long → "invalid PostgreSQL JSONL at line 1". Also any first doc whose length low byte is 9/10/13/32 has those bytes skipped before the check. Fix: test BSON plausibility first (`len` fits, `buf[len-1]===0`, first element type valid), and only then try JSON; or require `{"_t"` at the start.

**S2-4. Errors from a gzip that is actually a gzipped TAR, or a v7 tar.**
`index.html:2947`: any dropped `.gz` is treated as the database itself; a user who ran `openssl … | gunzip` style tooling and drops `backup.tar.gz` gets "unsupported database format". `isTar` (`index.html:2799-2801`) requires the `ustar` magic, so a v7/old-GNU tar (observed: `tar --format=v7`) inside a console backup is rejected. Both are robustness gaps rather than bugs; sniff the gunzipped content and accept tar by header checksum rather than magic.

**S2-5. Invalid UTF-8 in JSONL gives a context-free message.**
`index.html:2683` uses `TextDecoder({fatal:true})` over the whole file: observed `TypeError: The encoded data was not valid for encoding utf-8`, no line number. It also builds a single string of the whole decompressed file, which caps the supported size at V8's max string length (~512 MB-1 GB) with an `Invalid string length` error. Decode per line (split on `0x0A` bytes first).

**S2-6. Ambiguous database choice in `processInner` is silent.**
`index.html:3021-3043`: entries are keyed by basename and the last `db.gz` / `db` wins; if both `db` and `db-config.jsonl.gz` are present, raw `db` is decoded with hint `postgres_v1` and fails. If a backup ever carries more than one candidate, the choice is undocumented and unreported.

### S3 — Robustness gaps

**S3-1. No partial-result channel at all.** There is no warning list, counter or UI state for: documents dropped (`index.html:2591`, `2629`), resync skips, early stop (`2587`, `2625`), empty documents skipped (`index.html:2640`), docs before the first `select` parked in `unknown.misc` (`index.html:2645`), zip entries filtered out by the ratio guard (`index.html:2841`), JSON sidecars that failed to parse (`index.html:3003`), skipped tar member types. `status()` at `index.html:3048` always reports success. This is the root cause behind S1-2/3/4.

**S3-2. Everything runs synchronously on the main thread.** Measured in Node: bundled aes-js decrypts at ~11.7 MB/s (32 MB in 2.7 s), so a 100 MB console backup freezes the tab for ~8-9 s in decrypt alone before gunzip and BSON (~30 MB/s, 50 MB of small docs in 1.7 s, ~210 MB heap). `paint()` (`index.html:2918`) only yields between stages, so there is no progress or cancel inside a stage. Move the pipeline to a Worker (blob-URL worker keeps the single-file property) and use WebCrypto AES-CBC: NoPadding can be emulated by appending one block `E(0x10×16 ⊕ C_last)` produced with `encrypt(iv=C_last, 16×0x10)`, which is ~100× faster.

**S3-3. Smaller BSON per-call costs.** A new `TextDecoder` is constructed for every document and sub-document (`index.html:2523`); `bufToHex` (`index.html:2470`) builds an intermediate array per ObjectId. Hoist the decoder and use a lookup table.

**S3-4. Decrypt does not validate anything.** `decrypt` (`index.html:2850-2854`) and `decryptUnifi` (`index.html:2855-2860`) silently drop a ragged final partial block and never check padding, so a truncated file, a PKCS7-padded file and a file encrypted with a different key all "decrypt" and fail later with a container error. A future format (e.g. different key, `_v3` header, AES-GCM) would be reported as "not a recognised UniFi backup format" or a gzip/tar error. Recommend: after decrypt, check the expected inner magic immediately and say "decryption produced no recognisable content (wrong key or unknown backup version)"; report a ragged length as truncation; strip valid PKCS7 padding when present.

**S3-5. `repairZip` handles exactly the known case.** Observed: cutting 1-16 bytes from the end works (the EOCD signature survives); 21+ bytes fails with fflate's "invalid zip data". It cannot recover when the central directory itself is damaged (no local-header walk). Fine for the documented `.unf` behaviour; note it as the boundary.

**S3-6. GNU vs POSIX prefix field.** `index.html:2895` reads offset 345 as the ustar `prefix` without checking magic. In old-GNU headers (`ustar  \0`) that area holds atime/ctime/sparse data (zero unless `--incremental`/sparse), which would be prepended to the name as garbage. Check `magic === "ustar\0"` before using `prefix`. Also `size` parsing strips interior spaces (`index.html:2896`) and does not support GNU base-256 sizes (high bit set), which would throw "corrupt TAR header" for members ≥ 8 GiB (irrelevant in practice).

**S3-7. End-of-archive detection** (`index.html:2893`) stops on the first header whose first byte is 0 rather than two zero blocks; fine in practice, but combined with no checksum it means a zeroed header mid-archive silently ends extraction.

**S3-8. PostgreSQL.**
- Unknown `_vt` types are accepted (`index.html:2673-2677`): observed `{"_vt":"weird"}` passes validation unchanged. The README says the reader "fails loudly on anything it doesn't recognise". Either update the README or collect unknown `_vt` names into a warning.
- Bare JSON integers above 2^53 lose precision in `JSON.parse` (observed `12345678901234567890` → `12345678901234567000`); Postgres `bigint`/`numeric` values emitted as bare numbers would be silently rounded. Use a reviver with `context.source` (supported in current Chromium/Firefox) or keep numerics as strings.
- Aliasing collisions: `config.user_client` and any other schema's `user` both become view name `user` and are merged by `getCollection` (`index.html:3055-3058`, which filters by name across all namespaces). Same latent issue for BSON `ace` vs `ace_stat`. Filter views on `db` too.
- `decodePostgresValue` is run twice per row (`index.html:2705` for validation, `index.html:2754` for views), doubling JSON.parse cost of every JSONB column.
- `normaliseReferences` (`index.html:2728-2732`) maps any string under a key ending `_id`/`_ids` through `id_mapping`. Correct for the known fields; keys that hold IDs without that suffix (e.g. any `*_group` or `members` arrays) are not mapped. Cannot be verified without a real 10.6+/11.x fixture; flag for fixture testing.

### S4 — Nits

- `__proto__` element names (`index.html:2568`): `doc["__proto__"] = obj` replaces that document's prototype; the key disappears from `Object.keys`/JSON and its fields become visible through `in` and property reads. Observed: `{__proto__: {db, collection, EOF:true}, k}` → `keys ["k"]`, `'db' in doc === true`, so `parseArchive` (`index.html:2594`, `2597`) or the `__cmd` check (`index.html:2634`) could be steered by a crafted backup. No global `Object.prototype` pollution (verified). Use `Object.create(null)` or `Object.defineProperty`. PostgreSQL path is safe (`JSON.parse`/`Object.fromEntries`/spread create own properties; verified).
- Duplicate keys: last wins (observed). Invalid UTF-8 becomes U+FFFD (observed), so two distinct invalid keys can collide.
- `bson()` does not check the trailing NUL of nested documents or of strings (observed: string without terminator `"AB"` with length 2 decodes to `"A"`), and a final field may consume the document's terminator byte (`need()` allows `pos+n === end`).
- Boolean bytes other than 0/1 decode as `false` rather than erroring.
- Arrays (`index.html:2538`) take `Object.values` of the sub-document, so non-index keys are included as elements (observed `[0,1,9]` from `{"1":1,"0":0,"x":9}`). Harmless for valid data.
- Empty documents `{}` are dropped (`index.html:2640`) — real empty docs vanish.
- A user document that happens to contain `db`, `collection` and `CRC`/`EOF` keys is treated as a namespace header (`index.html:2597`). Check the field set exactly and only between terminators.
- `EOF` header handling blindly skips 4 bytes (`index.html:2601`) without checking they are `0xFFFFFFFF`.
- Typeflag test `typeflag === '\0' || typeflag === '\x00'` is redundant (`index.html:2908`), and `'7'` (contiguous file) is not treated as a regular file.
- `name.endsWith('/db.gz')` after `split('/').pop()` is dead code (`index.html:3023`).
- `unzipFilter` (`index.html:2841`) silently skips an entry whose claimed ratio exceeds 1100:1; then the error is "no supported Network database found", which hides the real reason.

---

## What a proper test suite needs (fixtures)

Real-world (redacted, committed as small fixtures or generated by a script):
1. `.unf` from Network 5.x/6.x (mongodump archive, `db.gz`).
2. `.unf` from Network 7.x-9.x (whatever format each used; confirm archive vs `__cmd` stream per version).
3. `.unf` from Network 10.x (`__cmd: select` stream).
4. `.unf` PostgreSQL `postgres_v1` from 10.6.x and 11.0.x (with `id_mapping`, `dynamic_part`, every aliased table).
5. `.unifi` console backups from UDM/UDM-Pro, UDR, UCG/UX, Cloud Key Gen2 (gzipped tar), and an older `unifi_core_backup` (plain tar).
6. `autobackup_*.unf` and renamed files (`.bin`, no extension) to exercise sniffing.

Synthetic, per stage (golden output = exact collections/doc counts and a warnings list):
- Decrypt: exact-block file; ragged length (+1…+15 bytes); truncated by one block; PKCS7-padded (1, 15, 16 bytes); zero-padded; wrong key; <16 bytes; empty file; already-decrypted zip / gzip / tar.
- ZIP: normal; EOCD trimmed by 1-18 bytes; trimmed by 19-22 (expected clean error); data descriptors (streamed `zip -`); zip64; stored vs deflated `db.gz`; corrupted entry CRC; unsupported method (bzip2/zstd); duplicate basenames in subfolders; both `db.gz` and `db-config.jsonl.gz`; ratio-guard trip.
- gzip: normal; trailing zeros 1-16; PKCS7 trailer; wrong ISIZE (smaller and larger); bad CRC; truncated body; flipped body byte; multi-member; empty member; FEXTRA/FNAME/FCOMMENT header flags.
- TAR: ustar with prefix; GNU `L` long name; GNU `K` + `L`; PAX `path=` and `size=`; global `g` header; hardlink/symlink to `db.gz`; dir entries; old-GNU header with non-zero atime area; v7 (no magic); bad header checksum; member truncated at EOF; single vs double zero-block end; trailing garbage after end.
- BSON (each type 0x01-0x13, 0x7F, 0xFF, plus 0x00 terminator handling): int64 ±2^53+1, INT64_MIN/MAX; datetime pre-1970, far future, out of JS range; decimal128 (1.5, NaN, Inf, -0); binary subtypes 0, 2 (old), 3/4 UUID, 5; regex with flags; dbpointer; code_w_scope; minkey/maxkey; undefined; nested 100 and 1,000 levels; unknown type 0x14 at top level and nested; string/cstring with invalid UTF-8; missing NULs; duplicate keys; `__proto__`, `constructor` keys; arrays with gaps and non-index keys; empty doc; doc length 4, 5, > buffer.
- mongodump archive: header-only; metadata-only collections (empty); interleaved blocks across ≥3 collections; EOF headers; `0xFFFFFFFF` at every boundary; 1-3 trailing bytes; truncated inside a doc, inside a header, inside a terminator; corrupt length mid-block; garbage between blocks; user doc containing `db`/`collection`/`CRC` keys.
- `__cmd` stream: docs before first select; failed/unparseable select doc; non-`select` `__cmd`; corrupt length mid-stream; random garbage block; false-positive tiny doc in garbage; first-doc length low byte = 0x7B / 0x0A / 0x20 (sniffing).
- PostgreSQL JSONL: BOM, CRLF, blank lines; invalid UTF-8 (with line number expected); invalid JSON; row before table; width mismatch; duplicate table; duplicate columns; each `_vt` (uuid, jsonb, timestamptz, inet, numeric, unknown); JSONB that is array/scalar in `dynamic_part`; bare bigint > 2^53; table without `id`; `id_mapping` ambiguous and chained; every `POSTGRES_TABLE_ALIASES` and `fieldAliases` entry; `postgres_v2` format rejection; 1 GB file (string-length limit).
- Top level: each error path asserting the exact message shown; a renamed `.unifi` whose later stage fails (S2-1); stale-load cancellation; a load that produces warnings must render a visible "partial" banner.

## Recommended structural fix (one change that addresses S1-S3)

Introduce a `LoadReport { warnings[], droppedDocs, resyncs, bytesSkipped, stoppedEarlyAt, integrity: {gzipCrc, zipCrc, tarChecksum} }` threaded through every stage, make every `catch`/`break` in the pipeline append to it, and render it as a banner plus a "Load details" panel. Then: stream-decode gzip (never size from ISIZE) with CRC and multi-member support; replace the length-only resync with a validated one; keep unknown BSON types as tagged raw values instead of discarding documents; and run the whole pipeline in a Worker with WebCrypto decrypt. Extract the pipeline into a plain ES module (it is already pure functions except for `status`) so the fixture suite above can run in Node CI against the exact code that ships.
