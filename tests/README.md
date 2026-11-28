# Tests

This tool uses two test layers to validate itself:

- **Add-on tests** (`run-tests.js` over `addons/`) are black-box: each is a
  whole sample add-on run through the full review pipeline, asserting two things -
  each rule's finding *locations* (`file:line`) against its spec, and the whole
  rendered report (text and JSON) against a byte-exact golden. They prove the right
  checks fire (at the right spots, and stay quiet elsewhere) and that the pipeline,
  the orchestrator and the formatter compose end to end. Coarse, but cheap to add -
  a folder plus a spec file, no test code. Regenerate an intended report change with
  `UPDATE_GOLDEN=1 npm test`.
- **Unit tests** (`unit/*.test.js`) are white-box: they import one module and
  assert its exact behavior - messages, edge cases, branches - that an add-on
  test (which only checks rule + location) can't pin down. Fine-grained and
  fast.

Rule of thumb: a new check gets a sample add-on proving it fires, plus unit
tests for its tricky cases (false positives, odd inputs, wording).


## Usage

```sh
npm test                # run both test layers
npm run test:addons     # run just the add-on harness
npm run test:unit       # run just the unit tests (node --test)
```


## Layout

- `run-tests.js` - the test runner.
- `addons/` - sample add-ons, one folder each. Nothing but the add-on lives there:
  the folder IS the artifact under review, so a file kept inside it is a file the
  review sees the add-on shipping.
- `expected/` - one `<add-on name>.json` per fixture: what that add-on is expected
  to trigger.
- `golden/` - one `<add-on name>.txt` and `.json` per fixture: the rendered report
  itself, locked byte for byte.
- `experiments-fixture/`, `library-hashes-fixture.txt`, `seed-caches.js` - the
  pre-seeded caches every suite runs against, which is what keeps them offline.
- `unit/` - npm unit test files (`*.test.js`).
- `schema-fixture/` - a small offline subset of the annotated WebExtension
  schema, so the suite needs no download. Used by the harness and by the
  schema/pipeline unit tests (described below).


### Add-on tests (`addons/`)

Each add-on is run through `runPipeline` in **XPI** mode against
`schema-fixture/`. Per rule, the findings' `file:line` locations are collected
and compared (order-insensitive, duplicates significant) to that add-on's spec in
`expected/<name>.json`:

```json
{
  "_comment": "what this add-on is meant to trigger",
  "expect": { "<rule>": ["background.js:4", "manifest.json"] }
}
```

Each location is `file:line` (or just `file` when a finding carries no line,
e.g. some manifest checks). A rule's list length is the hit count and each
entry says where. Rules with no findings are omitted. Any mismatch (or a thrown
pipeline) fails the run. The `_comment` documents each add-on's intent.

A spec may also carry an `"options"` object keyed by **real CLI
flags**, parsed the same way the CLI parses them (the core review opts always
win), so a fixture can exercise a flag-gated check - e.g.
`"options": { "--allow-experiments": true }`.

It may also carry a `"network"` map keyed by URL, saying what that URL serves:
`{ "sameAs": "<path in the fixture>" }`, `{ "body": "<text>" }`, `{ "json": <value> }`,
`{ "tgz": {...} }` or `{ "meta": {...} }` (a tarball or an unpkg listing built from fixture
files), or `{ "status": <code> }`. The review runs with the network switched off, as every
test does, and every answer comes from a cache seeded for the fixture from this map, so no
work folder is made ready for it:
- OSV, npm's downloads and GitHub's repositories: a run cache folder of the fixture's own,
  given to the review as `--cache-work-dir`. A `/v1/query` or `/v1/querybatch` answer names
  the `"name@version"` queries it answers in `"queries"`: a `/v1/query` answer answers each
  of them, a batch's `results` pair with them by position. Without it the harness throws.
- jsDelivr's hash lookup: the fixture's CDN lookup cache.
- Every other URL is a library source: the fixture's sources cache (`--cache-sources-dir`),
  seeded as the response its host gives, so the download runs through the real transport
  (the body read, the size caps, the status decision).

A declared status is seeded as the response the host gives instead of an answer, and played
by the real transport (src/util/net.js): `{ "status": 404 }` is the host having no such
thing, so a library source declared that way is unfetchable and the file it names is
reviewed as authored code rather than exempted, and a failure such as 503 ends the review.
A request the map does not declare is refused and fails the fixture, naming its URL.

**Add an add-on test:** drop a folder under `addons/` with a `manifest.json`
(plus any JS/HTML/CSS it needs), and an `expected/<that folder's name>.json`
listing the `file:line` locations you expect per rule. (Tip: run the harness once -
a mismatch prints the actual `got [...]` list to copy from.)

**SCA fixtures:** a fixture that instead holds two subfolders - `xpi/` (the
shipped built add-on, the authoritative manifest.json) and `src/` (the readable source
tree, e.g. a Vue `.vue`) - is run in **SCA** mode (source-code archive) rather than
XPI mode. The layout is auto-detected (no flag needed), and its spec sits in
`expected/` like every other. Use one when a check depends on the source/shipped split
or on a source format that only exists pre-build. An SCA spec may also carry a
`"preparation"` block, the fixture's build check: the harness then runs the build check for
real, step by step, its audits answered from its `"advisories"` seeded into the fixture's
run cache folder, which the build check and its review both read through `--cache-work-dir` (`"name@version"` to
a list of `id`, `severity` and `fixed`, empty for a release with none, and every release an
audit asks about named), starting from the fixture's `"from"` folder (`src/` by default),
and the review runs in the folder the build check leaves. With `"rescued": true` the
rescued copy is given the fixture's `src/` tree and comes out clean, so the review reports
what the rescue changed (`sca-dependencies-changed`). Without it the rescue is given up, and
the original is reviewed like any other source, its lock audit answered from that same
folder (`sca-unrescued`).

A selection, not the catalogue - every folder under `addons/` is a fixture:

| Add-on | Exercises |
| --- | --- |
| `all-checks` | Triggers every deterministic violation check at once - the broad smoke test. (`missing-library` / `obfuscated-code` need a bundled or minified file, so neither shows here.) |
| `clean` | A well-formed add-on - expects zero findings. |
| `unknown-api` | `unknown-api`: an unknown namespace + an unknown member. |
| `deprecated` | `deprecated-api`: a deprecated member. Its API newer than `strict_min_version` escalates to `strict-min-version-api`. |
| `deprecated-namespace` | `deprecated-api` via a namespace-level annotation. |
| `missing-permission` | `missing-permission`: a called API needs permissions that aren't declared. |
| `storage-permission` | `missing-permission` for the namespace-level `storage` permission. |
| `optional-permission` | An optional (runtime-granted) permission is not flagged as unused. |
| `manifest-key-ok` | A required manifest.json key (`action`) is declared - no false positive, and `manifest:action` is not reported as a missing permission. |
| `manifest-key-wrong-version` | A wrong-MV manifest key (`browser_action` on MV3) → `missing-permission` + `unrecognized-manifest-key`. |
| `invalid-manifest` | `manifest-missing-key` (a missing required key) + `manifest-unknown-permission` (a bad permission value) + `unrecognized-manifest-key` (an unknown top-level key). |
| `manifest-trailing-comma` | `manifest-invalid-json`: a trailing comma, which Thunderbird's manifest reader refuses. |
| `manifest-latin1` | `manifest-invalid-json`: a Latin-1 byte, which Thunderbird's strict UTF-8 decoding refuses. |
| `manifest-utf16` | A manifest.json stored as UTF-16LE behind a byte-order mark, which Thunderbird reads - expects zero findings. |
| `locale-messages-invalid` | `locale-messages-invalid`: one `_locales` folder's messages.json has a trailing comma. |
| `default-locale-wrong-folder` | `default-locale-unused`: default_locale names a locale with no `_locales/<lang>/` folder. |
| `experiment-schema-invalid` | `experiment-schema-invalid`: an allowed Experiment whose second schema file has a trailing comma. |
| `manifest-line-comments` | `//` comments in manifest.json (whole-line, trailing, and `//` inside a string), which Thunderbird removes before parsing - expects zero findings. |
| `bundled-files` | `bundled-files`: a referenced file (`content_scripts`) isn't packaged. |
| `remote-code` | `remote-resources` (remote `<script src>` + remote `@import`) and `eval-call`. |
| `unsafe-html` | `unsafe-html`: every `innerHTML` write is flagged (static and dynamic alike). Only an empty/null clear is exempt. |
| `experiment-disallowed` | An Experiment (`experiment_apis`) reviewed with experiments off (default): `experiment-not-allowed` on the `experiment_apis` line, which aborts the review. |
| `experiment-allowed-no-strict-max` | An Experiment with no `strict_max_version`, reviewed with `"options": { "--allow-experiments": true }`: `experiment-missing-strict-max-version` (and `experiment-not-allowed` stays silent). |
| `strict-max-not-experiment` | `non-experiment-strict-max-version`: a non-Experiment that pins `strict_max_version` (warning). |
| `theme-experiment-no-strict-max` | A theme experiment (`theme_experiment`) with no `strict_max_version`: `theme-experiment-missing-strict-max-version` (error). |
| `theme-experiment-strict-max` | A theme experiment that pins `strict_max_version`: clean, `non-experiment-strict-max-version` stays silent. |
| `vue-sca-handler` | SCA mode (`xpi/`+`src/` layout): a Vue `.vue` whose multi-statement `@` handler carries an `innerHTML` sink - `unsafe-html` fires on the handler line, proving the handler is parsed (no `unparsable-file` coverage gap) and still scanned. |


### Unit tests (`unit/`)

Simple npm unit test files, one per module or scanner. Each imports the unit
directly and asserts its behavior, so a failure pinpoints the cause instead of
a whole-pipeline mismatch. Most need no fixtures, and a few load the offline
`schema-fixture/`.

**Add a unit test:** drop a `<name>.test.js` under `unit/` that imports the
module under test and asserts with `node:test` and `node:assert`. The
`npm run test:unit` glob picks it up automatically - no registration. For a
check module, fake a minimal `ctx` instead of running the pipeline (a check
returns its findings + escalations, and repacking those as manual-review items is the
orchestrator's job, covered by `escalation.test.js`).

A selection, not the catalogue - `unit/` holds one file per module or scanner:

| File | Covers |
| --- | --- |
| `api-usage.test.js` | The Babel-based API-usage extractor - `browser`/`messenger`/`chrome` call chains, plus the aliasing/dynamic-access limitations it reports. |
| `bundled-files.test.js` | `bundled-files` robustness against malformed/partial manifests, plus schema-directed / bridge detection of files referenced by loader API calls. |
| `escalation.test.js` | `manualEscalations` - a check's cases repacked as manual refs, carrying locus, data and the code-review / manual-review bucket flag. |
| `format.test.js` | The text / JSON report renderers - notably that the Manual review list is in the text report but omitted from JSON. |
| `html-parse.test.js` | HTML parsing via parse5 - inline vs `src` scripts, and `>` inside attribute values - the cases a regex scanner mishandles. |
| `invalid-manifest.test.js` | The `manifest-*` error-level checks (invalid JSON, missing manifest or key, version mismatch, unknown permission) and `unrecognized-manifest-key` / `mistyped-manifest-value` (unknown keys + deep ajv value-type validation). |
| `json.test.js` | `parseExtensionJson`, the reader for files Thunderbird's extension loader reads (manifest.json, Experiment schemas, `_locales` messages, API schemas): `//` comments accepted, every other JSON5 extension refused. |
| `load.test.js` | Add-on loading - an XPI holding a symlink is refused, a source archive's symlinks are skipped and recorded, real files kept. |
| `loader-files.test.js` | The file-loader extractor (`scanLoaderRefs`) - schema-directed type walking for derived loaders, plus the bridge for `getURL`/`executeScript`/`insertCSS`/`tabs.create`/`setPopup`. |
| `build-check.test.js` | The build check of a source code review, one hand-back at a time: the folders the record names, the lock audit that decides a rescue, the rescued copy's steps, a rescue given up, runs cut short, forged records, and `sca-dependencies-changed` - against OSV answers seeded into a run cache folder outside the work folder, which the record names as its `--cache-work-dir`. |
| `start.test.js` | "load the .xpi" (`src/review/start.js`): the work folder it creates, the add-on's copy in its `xpi/`, the folder it refuses, and the review that reads that copy and never extracts the add-on itself. |
| `pipeline.test.js` | End-to-end `runPipeline` against the schema fixture (read-only: line numbers match the source, nothing written back), including a review that ends because a host gave no answer (an unpkg listing, an OSV query, a stale-schema refresh). |
| `remote-code.test.js` | The remote-code scanners and the `remote-resources` / `eval-call` checks. |
| `responses.test.js` | The report-assembly resolver - filling a finding's message from the registry `response` (by ruleId), system `messages`, and manual-item `instructions`, with `{{item}}` substitution. |
| `rules.test.js` | The deterministic rule modules and the `Registry`-driven loader (`loadRegistry`, `loadChecks` - including its hard-throw on a missing module). |
| `schema-index.test.js` | The `SchemaIndex` resolver (namespaces, `$extend` merge, permission/manifest-key sets) against the schema fixture. |
| `unsafe-html.test.js` | The unsanitized-HTML scanner (`innerHTML`/`outerHTML`/`srcdoc`/`insertAdjacentHTML`). |
| `vendor-resolve.test.js` | `resolveVendor`: the VENDOR file parse (which files are treated as third-party), and the dependency declarations of a built XPI and of a source review. |


### Schema fixture (`schema-fixture/`)

The review matches API calls against Thunderbird's [annotated WebExtension
schemas](https://github.com/thunderbird/webext-annotated-schemas). Downloading
the real set would make the suite slow, online, and prone to drift as upstream
changes, so `schema-fixture/` is instead a tiny hand-built subset in the **same
JSON format** the tool consumes. (The real download nests its files under a
`schema-files/` subfolder - the loader also accepts a flat directory, which the
fixture uses.)

One file per namespace (`action`, `clipboard`, `compose`, `legacy`, `manifest`,
`messageDisplayScripts`, `messages`, `runtime`, `scripting`, `storage`, `tabs`),
each an
array of namespace objects with `functions` / `events` / `properties` /
`types`. The entries are deliberately seeded with the annotations the checks
key off:

| Annotation | Drives | In the fixture |
| --- | --- | --- |
| `permissions` (namespace / function) | `missing-permission`, `unused-permission` | `messages` → `messagesRead`, `messages.move` → `accountsRead` + `messagesMove` |
| `deprecated` | `deprecated-api` | the whole `legacy` namespace, `messages.oldOne` |
| `version_added` vs the add-on's `strict_min_version` | `strict-min-version-api` | `messages.future` (added `200`) is newer than the `deprecated` add-on's `128.0` |
| `$extend` of `manifest` types | the valid permission + manifest-key sets for `missing-permission` / `manifest-unknown-permission` | the `Permission` enum, `manifest:action` |

To exercise a new schema shape, add or extend a file here (and update the
affected add-on's spec in `expected/`).
