// End-to-end test for the review pipeline, against the offline schema fixture.
// The tool is read-only: it never reformats or repacks the submission.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  populateCtx,
  runPipeline,
  resolveReviewSchema,
} from "../../src/pipeline.js";
import { loadTheXpi } from "../../src/review/start.js";
import { readRecord } from "../../src/review/record.js";
import { workPaths } from "../../src/util/dest.js";
import {
  fixtureCacheOpts,
  freshWorkFolder,
  loadAndReview,
  osvEntries,
  popularityEntries,
  seedDownload,
  seeded,
  seedSourcesCache,
  seedWorkCache,
} from "../seed-caches.js";
import { createHash } from "node:crypto";
import { NoAnswerError } from "../../src/util/net.js";
import { allSchemaBranches, cachedZipPath } from "../../src/schema/fetch.js";

// A cache pre-seeded from the fixtures, so the pipeline's schema / experiments /
// library-hash fetches all hit disk - these runs stay offline.
const OFFLINE = fixtureCacheOpts();

/** A review in a fresh work folder of its own, loaded first as every review is - unless the
 *  test names the folder itself. */
function runReview(opts) {
  return loadAndReview(opts);
}

function tmpAddon(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrr-"));
  for (const [name, content] of Object.entries(files)) {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
  return dir;
}

// Review reports the finding at its original line 1 (no pretty-print shift) and
// leaves the source file on disk untouched (read-only: no reformat, no pack).
// (Uses a debugger statement as the probe: a WebExtension background script
// cannot run eval & friends without a permissive CSP, so those file checks skip it -
// see src/lib/eval-scan.js.)
test("review: read-only, and line numbers match the submitted source", async () => {
  const src = tmpAddon({
    "manifest.json":
      '{"manifest_version":3,"name":"Review Lines","version":"1.0",' +
      '"background":{"scripts":["bg.js"]}}',
    "bg.js": "const x=1;debugger;\n",
  });

  const result = await runReview({
    addonPath: src,
    ...OFFLINE,
  });

  // debugger-statement escalates rather than rejecting, so the probe reads the item
  // list - the line is what matters here either way.
  const item = (result.meta.manualReview ?? []).find(
    (m) => m.ruleId === "debugger-statement"
  );
  assert.ok(item, "expected a debugger-statement item");
  assert.equal(item.loc.line, 1);
  assert.equal(result.meta.reviewed, true);
  // The source file on disk is untouched.
  assert.equal(
    fs.readFileSync(path.join(src, "bg.js"), "utf8"),
    "const x=1;debugger;\n"
  );

  fs.rmSync(src, { recursive: true, force: true });
});

const EXPERIMENT_MANIFEST =
  '{"manifest_version":3,"name":"Exp","version":"1.0",' +
  '"background":{"scripts":["bg.js"]},' +
  '"experiment_apis":{"myApi":{"schema":"s.json",' +
  '"parent":{"scopes":["addon_parent"],"script":"impl.js","paths":[["myApi"]]}}}}';

// The eval lives in the privileged Experiment implementation (impl.js), which is
// OUTSIDE the pure WebExtension tree - the one place the eval-call file check
// scans (a WebExtension sandbox needs a permissive CSP to run eval, flagged
// separately by csp-unsafe-*).

// An Experiment add-on submitted without --allow-experiments rejects outright:
// experiment-not-allowed runs first and aborts the review, so no other check runs (the
// eval in impl.js that would otherwise fire is never scanned), with no manual-review
// reminders and no AI summaries.
test("invalid Experiment: only the reject check runs, nothing else", async () => {
  const src = tmpAddon({
    "manifest.json": EXPERIMENT_MANIFEST,
    "bg.js": "browser.myApi.doThing();\n",
    "impl.js": 'this.myApi = class { getAPI() { eval("y"); return {}; } };\n',
  });

  const result = await runReview({
    addonPath: src,
    ...OFFLINE,
  });

  assert.deepEqual(
    result.findings.map((f) => f.ruleId),
    ["experiment-not-allowed"]
  );
  assert.deepEqual(result.meta.checksRun, ["experiment-not-allowed"]);
  assert.deepEqual(result.meta.manualReview, []);
  assert.equal(result.summarize, undefined);
  assert.equal(result.summarizeAddon, undefined);

  fs.rmSync(src, { recursive: true, force: true });
});

// Control: with --allow-experiments the same add-on takes the normal path - the
// eval-call check fires (on the impl.js Experiment code, outside the WebExtension
// tree) and the reject check does not run.
test("allowed Experiment: normal review runs, no reject", async () => {
  const src = tmpAddon({
    "manifest.json": EXPERIMENT_MANIFEST,
    "bg.js": "browser.myApi.doThing();\n",
    "impl.js": 'this.myApi = class { getAPI() { eval("y"); return {}; } };\n',
  });

  const result = await runReview({
    addonPath: src,
    ...OFFLINE,
    allowExperiments: true,
  });

  const ids = result.findings.map((f) => f.ruleId);
  assert.ok(ids.includes("eval-call"), "eval-call fires in normal mode");
  assert.ok(!ids.includes("experiment-not-allowed"));

  fs.rmSync(src, { recursive: true, force: true });
});

// The reject check ends a review early, so the check lists cannot reach it: a rejected
// Experiment is rejected whatever they say, and only --allow-experiments lets one through,
// whose review registers its own APIs (browser.myApi resolves, so unknown-api is silent).
test("a rejected Experiment is rejected whatever the check lists say", async () => {
  const src = tmpAddon({
    "manifest.json": EXPERIMENT_MANIFEST,
    "bg.js": "browser.myApi.doThing();\n",
    "impl.js": 'this.myApi = class { getAPI() { eval("y"); return {}; } };\n',
  });
  const review = (extra) => runReview({ addonPath: src, ...OFFLINE, ...extra });
  for (const lists of [
    { checksSkip: ["experiment-not-allowed"] },
    { checksOnly: ["unknown-api"] },
  ]) {
    const { findings, meta } = await review(lists);
    assert.deepEqual(
      findings.map((f) => f.ruleId),
      ["experiment-not-allowed"],
      JSON.stringify(lists)
    );
    assert.deepEqual(meta.checksRun, ["experiment-not-allowed"]);
  }
  const allowed = (await review({ allowExperiments: true })).findings.map(
    (f) => f.ruleId
  );
  assert.ok(!allowed.includes("experiment-not-allowed"));
  assert.ok(!allowed.includes("unknown-api"), "its APIs are registered");
  fs.rmSync(src, { recursive: true, force: true });

  // Submitted as source, it is a source review.
  const fixture = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    "..",
    "addons",
    "experiment-disallowed-sca"
  );
  const { meta } = await runReview({
    addonPath: path.join(fixture, "xpi"),
    scaExtracted: path.join(fixture, "src"),
    scaHints: { experiments: "experiment" },
    ...OFFLINE,
  });
  assert.equal(meta.scaFolders.packageRoot, meta.scaFolders.source);
  assert.deepEqual(meta.checksRun, ["experiment-not-allowed"]);
});

// A link named node_modules is a link like any other here. Nothing installs anything into
// an add-on, so the name earns it no special handling: the XPI holding it is refused before
// any review starts, and nothing behind the link is read.
test("add-on: a node_modules symlink out of the package refuses the XPI", async () => {
  const outside = tmpAddon({ "secret/payload.js": "exfiltrate();\n" });
  const src = tmpAddon({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Linked",
      version: "1.0",
      background: { scripts: ["bg.js"] },
    }),
    "bg.js": "browser.runtime.onInstalled.addListener(() => {});\n",
  });
  fs.symlinkSync(
    path.join(outside, "secret"),
    path.join(src, "node_modules"),
    "dir"
  );

  await assert.rejects(runReview({ addonPath: src, ...OFFLINE }), {
    message:
      "Invalid XPI: node_modules is a symbolic link (an add-on must contain regular files only).",
  });

  [src, outside].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

// Every review has a work folder, named by its caller: a caller that forgot is a wiring
// error, refused before anything is read or written, rather than a review put somewhere
// nobody chose.
test("a review with no work folder is a wiring error", async () => {
  const src = tmpAddon({
    "manifest.json": '{"manifest_version":3,"name":"No Work","version":"1.0"}',
  });
  await assert.rejects(runPipeline({ addonPath: src, ...OFFLINE }), {
    name: "LinterError",
    message: /no workFolder/,
  });
  fs.rmSync(src, { recursive: true, force: true });
});

// The other half: a real node_modules DIRECTORY in an add-on is shipped content, so its
// files are held like any other and are reviewed at their own paths. The fixture
// xpi-shipped-node-modules pins the reported shape. This pins the seam.
test("add-on: a shipped node_modules folder is reviewed like any other folder", async () => {
  const src = tmpAddon({
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Shipped",
      version: "1.0",
      background: { scripts: ["bg.js"] },
    }),
    "bg.js": "browser.runtime.onInstalled.addListener(() => {});\n",
    "node_modules/dep/index.js": 'function f() { return eval("1 + 1"); }\n',
  });

  const { findings } = await runReview({ addonPath: src, ...OFFLINE });

  assert.ok(
    findings.some(
      (f) => f.ruleId === "eval-call" && f.file === "node_modules/dep/index.js"
    ),
    "code inside the shipped folder is reviewed at its own path"
  );
  // committed-node-modules is input: sca: an installed tree is build output only where a
  // reviewer installs one, so it says nothing about a packaged add-on.
  assert.ok(
    !findings.some((f) => f.ruleId === "committed-node-modules"),
    "the source-submission check does not reach across to the add-on"
  );

  fs.rmSync(src, { recursive: true, force: true });
});

// ---- a host that gives no answer ends the review ----

// The add-on ships lodash under its own file name, package.json + the lock name the
// release, its unpkg listing matches the shipped bytes, and the OSV audit of the release
// rejects. Each answer the review needs comes from a cache the test seeded (lodashCaches),
// and one host's seeded response is no answer.
const LODASH = path.resolve("tests/addons/package-range-locked-shipped");
const LISTING = "https://unpkg.com/lodash@4.17.21/?meta";

const lodashListing = () => {
  const bytes = fs.readFileSync(path.join(LODASH, "lib/collection-helpers.js"));
  const sri = createHash("sha256").update(bytes).digest("base64");
  return {
    type: "directory",
    files: [{ path: "/lodash.core.js", integrity: `sha256-${sri}` }],
  };
};

/** The review's caches for the lodash add-on, as runPipeline opts: npm's downloads reading,
 *  the unpkg `listing` and the OSV `osv` entries when given. */
const lodashCaches = (listing, osv = {}) => ({
  workCache: seedWorkCache({
    osv,
    popularity: popularityEntries({
      npm: { lodash: { downloads: 50000000 } },
    }),
  }),
  sourcesCache: seedSourcesCache({
    meta: listing ? { [LISTING]: listing } : {},
  }),
});

// AUDITS #49: a refused listing read as "lodash is not shipped" would drop the declaration
// before its audit and pass the add-on clean.
test("a listing unpkg does not answer ends the review instead of passing it", async () => {
  await assert.rejects(
    runReview({
      addonPath: LODASH,
      ...OFFLINE,
      ...lodashCaches(seeded({ status: 503 })),
    }),
    (err) =>
      err instanceof NoAnswerError &&
      err.message.includes("unpkg.com") &&
      err.message.includes("HTTP 503")
  );
});

// An OSV outage that recorded nothing would read as a release with no advisories.
test("an OSV query that gets no answer ends the review", async () => {
  await assert.rejects(
    runReview({
      addonPath: LODASH,
      ...OFFLINE,
      ...lodashCaches(
        lodashListing(),
        osvEntries({ query: { "lodash@4.17.21": seeded({ status: 502 }) } })
      ),
    }),
    (err) =>
      err instanceof NoAnswerError &&
      err.message.includes("api.osv.dev") &&
      err.message.includes("HTTP 502")
  );
});

// A schema cache known to be too old for the add-on is refreshed. A refresh that gets no
// answer ends the review rather than reviewing against the stale copy. The refresh asks
// the mv2 branch first, whose cached file holds the host's 503 in place of a copy, while
// the mv3 add-on's own branches stay readable stale copies.
test("a stale schema cache whose refresh gets no answer ends the review", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "wl-stale-schema-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  fs.cpSync(OFFLINE.schemaCache, cacheDir, { recursive: true });
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  for (const f of fs.readdirSync(cacheDir)) {
    fs.utimesSync(path.join(cacheDir, f), old, old);
  }
  const [first] = allSchemaBranches();
  assert.match(
    first,
    /-mv2$/,
    "the refresh starts outside the add-on's branches"
  );
  seedDownload(cachedZipPath(cacheDir, first), { status: 503 });
  await assert.rejects(
    resolveReviewSchema({
      cacheDir,
      manifest: {
        manifest_version: 3,
        browser_specific_settings: {
          gecko: { id: "x@example.invalid", strict_max_version: "999.*" },
        },
      },
    }),
    NoAnswerError
  );
});

// The context a review's checks read is made before any of them runs, and made without a
// trace in the work folder: no name is added, removed or claimed there, so a run can make it
// in a folder it does not review in yet. The review that follows reads it as it is.
test("populating the context writes nothing into the work folder", async () => {
  const src = tmpAddon({
    "manifest.json": '{"manifest_version":3,"name":"Ctx","version":"1.0"}',
    "bg.js": "browser.runtime.id;\n",
  });
  const workFolder = freshWorkFolder();
  loadTheXpi(src, workFolder);
  const listing = () =>
    fs.readdirSync(workFolder, { recursive: true }).map(String).sort();
  const before = listing();
  const ctx = await populateCtx(
    { addonPath: src, workFolder, ...OFFLINE },
    workPaths(workFolder),
    null
  );
  assert.deepEqual(listing(), before);
  assert.deepEqual(Object.keys(ctx).sort(), [
    "forkCandidates",
    "listing",
    "manifest",
    "meta",
    "mode",
    "registry",
    "scaArchive",
    "schema",
    "schemaBranch",
    "schemaChannel",
    "schemaSource",
    "siblings",
    "verification",
  ]);
  assert.equal(ctx.manifest.json.name, "Ctx");
  fs.rmSync(src, { recursive: true, force: true });
});

// The fork question: where a name the add-on states matches an add-on in the ATN catalog, a
// case names the candidate, and the plain question is asked as in every review. The catalog
// is matched once, and what it found is kept in the record for every later run of the review.
test("a name matching an add-on on ATN asks about the candidate and the plain question", async () => {
  const src = tmpAddon({
    "manifest.json":
      '{"manifest_version":3,"name":"Ferngully Mailer Lite","version":"1.0",' +
      '"browser_specific_settings":{"gecko":{"id":"lite@example.invalid"}}}',
  });
  const workFolder = freshWorkFolder();
  const result = await runReview({ addonPath: src, workFolder, ...OFFLINE });
  const ids = result.meta.manualReview.map((m) => m.ruleId);
  assert.ok(ids.includes("forked-add-on-candidates"), ids.join(", "));
  assert.ok(ids.includes("forked-add-on"), ids.join(", "));
  const cases = result.meta.manualReview.filter(
    (m) => m.ruleId === "forked-add-on-candidates"
  );
  assert.deepEqual(
    cases.map((m) => m.item),
    ["Ferngully Mailer (slug: ferngully-mailer)"]
  );
  assert.deepEqual(readRecord(workFolder).forkCandidates, [
    { name: "Ferngully Mailer", slug: "ferngully-mailer" },
  ]);
});

test("a name matching nothing on ATN asks the fork question plain", async () => {
  const src = tmpAddon({
    "manifest.json": '{"manifest_version":3,"name":"Lantern","version":"1.0"}',
  });
  const workFolder = freshWorkFolder();
  const result = await runReview({ addonPath: src, workFolder, ...OFFLINE });
  const ids = result.meta.manualReview.map((m) => m.ruleId);
  assert.ok(ids.includes("forked-add-on"), ids.join(", "));
  assert.ok(!ids.includes("forked-add-on-candidates"), ids.join(", "));
  assert.deepEqual(readRecord(workFolder).forkCandidates, []);
});

// No catalog to match against is no exit: the review goes on, and asks the plain question.
test("a review with no ATN catalog asks the fork question plain", async () => {
  const src = tmpAddon({
    "manifest.json":
      '{"manifest_version":3,"name":"Ferngully Mailer Lite","version":"1.0"}',
  });
  const extCatalogCache = fs.mkdtempSync(path.join(os.tmpdir(), "no-catalog-"));
  seedDownload(path.join(extCatalogCache, "all.json"), { status: 503 });
  const workFolder = freshWorkFolder();
  const result = await runReview({
    addonPath: src,
    workFolder,
    ...OFFLINE,
    extCatalogCache,
  });
  const ids = result.meta.manualReview.map((m) => m.ruleId);
  assert.ok(ids.includes("forked-add-on"), ids.join(", "));
  assert.ok(!ids.includes("forked-add-on-candidates"), ids.join(", "));
  assert.equal(readRecord(workFolder).forkCandidates, null);
});
