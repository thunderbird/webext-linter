// Unit tests for the new deterministic rule modules and the yaml-driven loader.

import {
  withManifest,
  parsedSources,
  parsed,
  siblingsOf,
  manifestOf,
  addonOf,
  noManifest,
  allOf,
} from "./manifest-ctx.js";
import {
  ARTIFACT_XPI,
  ARTIFACT_SCA,
  ARTIFACT_NONE,
  assertLocus,
} from "../../src/lib/artifacts.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SECTIONS } from "../../src/checks/registry-schema.js";
import { selectionOf } from "../../src/pipeline.js";
import { CHECK_FACTS } from "../../src/checks/registry-vocabulary.js";
import { buildResultFact } from "../../src/report/loop.js";
import { valuesOf } from "../../src/report/phases.js";
import { ERROR_CLASS } from "../../src/lib/enum.js";
import { LinterError } from "../../src/lib/errors.js";
import { reviewData } from "../../src/review/products.js";
import syncXhr from "../../src/checks/rules/sync-xhr.js";
import debuggerStatement from "../../src/checks/rules/debugger-statement.js";
import asyncOnMessage from "../../src/checks/rules/async-onmessage.js";
import minimizeHostPermissions from "../../src/checks/rules/minimize-host-permissions.js";
import codeSanity from "../../src/checks/rules/code-sanity.js";
import deprecatedApi from "../../src/checks/rules/deprecated-api.js";
import missingPermission from "../../src/checks/rules/missing-permission.js";
import experimentMissingMax from "../../src/checks/rules/experiment-missing-strict-max-version.js";
import experimentManualReview from "../../src/checks/rules/experiment-manual-review.js";
import experimentUnknownApi from "../../src/checks/rules/experiment-unknown-api.js";
import suitabilityForListing from "../../src/checks/rules/suitability-for-listing.js";
import nonExperimentMax from "../../src/checks/rules/non-experiment-strict-max-version.js";
import themeExperimentMissingMax from "../../src/checks/rules/theme-experiment-missing-strict-max-version.js";
import experimentNotAllowed from "../../src/checks/rules/experiment-not-allowed.js";
import missingLibrary from "../../src/checks/rules/missing-library.js";
import minifiedCode from "../../src/checks/rules/minified-code.js";
import obfuscatedCode from "../../src/checks/rules/obfuscated-code.js";
import {
  VERDICT,
  URL_CLASS,
  OVERTNESS,
  REVIEW_MODE,
} from "../../src/lib/enum.js";
import vendorVulnerable from "../../src/checks/rules/vendor-vulnerable.js";
import vendorVulnerableDev from "../../src/checks/rules/vendor-vulnerable-dev.js";
import { rawSha256 } from "../../src/normalize/hash.js";
import { classifyBundled } from "../../src/lib/bundled.js";
import trademarkViolation from "../../src/checks/rules/trademark-violation.js";
import trademarkThunderbirdLocale from "../../src/checks/rules/trademark-thunderbird-locale.js";
import trademarkThunderbirdName from "../../src/checks/rules/trademark-thunderbird-name.js";
import { isEnglishLocale } from "../../src/lib/locales.js";
import { offFormThunderbird } from "../../src/lib/trademark.js";
import coreSymbolInWebext from "../../src/checks/rules/core-symbol-in-webext.js";
import missingEnglish from "../../src/checks/rules/missing-english-localization.js";
import unparsableFile from "../../src/checks/rules/unparsable-file.js";
import unanalysableFile from "../../src/checks/rules/unanalysable-file.js";
import localeMessagesInvalid from "../../src/checks/rules/locale-messages-invalid.js";
import experimentSchemaInvalid from "../../src/checks/rules/experiment-schema-invalid.js";
import dataExfiltration from "../../src/checks/rules/data-exfiltration.js";
import buildReviewRule from "../../src/checks/rules/build-review.js";
import buildUnsafe from "../../src/checks/rules/build-unsafe.js";
import buildRegistryRedirect from "../../src/checks/rules/build-registry-redirect.js";
import committedNodeModules from "../../src/checks/rules/committed-node-modules.js";
import scaInvalidSymlink from "../../src/checks/rules/sca-invalid-symlink.js";
import { SYMLINK_CAUSE } from "../../src/lib/enum.js";
import scaPackageFileMissing from "../../src/checks/rules/sca-package-file-missing.js";
import scaXpiDeclaresVendoring from "../../src/checks/rules/sca-xpi-declares-vendoring.js";
import scaXpiFullyIncluded from "../../src/checks/rules/sca-xpi-fully-included-in-archive.js";
import scaPackageFileInvalid from "../../src/checks/rules/sca-package-file-invalid.js";
import scaLockFileMissing from "../../src/checks/rules/sca-lock-file-missing.js";
import scaLockFileInvalid from "../../src/checks/rules/sca-lock-file-invalid.js";
import scaLockFileMultiple from "../../src/checks/rules/sca-lock-file-multiple.js";
import cleartextTransmission from "../../src/checks/rules/cleartext-transmission.js";
import privacyPolicy from "../../src/checks/rules/privacy-policy.js";
import missingEnglishAtn from "../../src/checks/rules/missing-english-atn-localization.js";
import missingAtnDescription from "../../src/checks/rules/missing-atn-description.js";
import missingAtnThemeDescription from "../../src/checks/rules/missing-atn-theme-description.js";
import missingPayment from "../../src/checks/rules/missing-payment-disclosure.js";
import forkedCandidates from "../../src/checks/rules/forked-add-on-candidates.js";
import iconTrademark from "../../src/checks/rules/icon-trademark-imitation.js";
import nativeMessaging from "../../src/checks/rules/native-messaging.js";
import defaultLocaleMissing from "../../src/checks/rules/default-locale-missing.js";
import defaultLocaleUnused from "../../src/checks/rules/default-locale-unused.js";
import addonIconMissing from "../../src/checks/rules/addon-icon-missing.js";
import unrecognizedManifestKey from "../../src/checks/rules/unrecognized-manifest-key.js";
import backgroundModule from "../../src/checks/rules/background-module.js";
import unusedPermissionProducer from "../../src/checks/rules/unused-permission.js";
import unrecognizedFileType from "../../src/checks/rules/unrecognized-file-type.js";
import bundledFiles from "../../src/checks/rules/bundled-files.js";
import minimizeWar from "../../src/checks/rules/minimize-web-accessible-resources.js";
import unsafeHtml from "../../src/checks/rules/unsafe-html.js";
import { scanNetworkSinks } from "../../src/parse/network-sinks.js";
import { parseApiUsage } from "../../src/parse/api-usage.js";
import { getPermissionAnalysis } from "../../src/lib/permissions.js";
import {
  assertEntries,
  assertPhaseVerbSubsets,
  loadChecks,
  loadRegistry,
  assertEarlyExit,
  assertLlmVerification,
  runOneCheck,
  abortsReview,
  assertRequiredSections,
  Registry,
  modeEligible,
  conditionEligible,
  checkFacts,
  ctxForRule,
} from "../../src/checks/registry.js";
import { finding, SEVERITY } from "../../src/report/finding.js";
import { entriesFor } from "../../src/report/handback.js";

// loadChecks groups its result by phase (a check's phase IS the list it lands in).
// Flatten it when a test cares about the checks themselves, not which phase they run in.
const allChecks = (byPhase) => [...byPhase.values()].flat();

/** The one loaded check with this id. `only` names it, but the checks that end a review early
 *  load beside it whatever `only` says (checkSelected). */
const loadedCheck = async (id) =>
  allChecks(await loadChecks(loadRegistry(), { only: [id] })).find(
    (c) => c.id === id
  );

/** Every check `opts` loads in some review: the build checks split the source reviews by the
 *  reviewer's build decision (`build-judged`, `build-safe`), so no one review loads all of
 *  them. In registry order, each once. */
async function everyCheck(registry, opts = {}) {
  const loaded = new Map();
  for (const decision of [
    {},
    { "build-judged": true, "build-safe": true },
    { "build-judged": true, "build-safe": true, "build-attempted": true },
    { "build-judged": true, "build-safe": false },
    // A listing read, which the listing checks need, and one that says the submission is a
    // theme, which its own description check reads.
    { listing: true, "listing-payment-known": true },
    { listing: true, "listing-theme": true },
    // An Experiment that is not a published draft, the only one a person reads by hand.
    { "custom-experiment": true },
  ]) {
    for (const c of allChecks(
      await loadChecks(registry, {
        facts: checkFacts({ ...opts, ...decision }),
      })
    )) {
      loaded.set(c.id, c);
    }
  }
  const order = registry.checkIds();
  return [...loaded.values()].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id)
  );
}
import unknownApi from "../../src/checks/rules/unknown-api.js";
import { resolveApiUsages, unknownApis } from "../../src/lib/api-resolution.js";
import { sinkLabel } from "../../src/lib/outbound-sinks.js";
import strictMaxVersionApi from "../../src/checks/rules/strict-max-version-api.js";
import strictMinVersionApi from "../../src/checks/rules/strict-min-version-api.js";
import { loadSchemaFiles } from "../../src/schema/load.js";
import { buildSchemaIndex, SchemaIndex } from "../../src/schema/index.js";
import { collectJsSources } from "../../src/addon/sources.js";
import { runExtractionPass, apiUsageOf } from "../../src/checks/extract.js";
import { readVendorDeclarations } from "../../src/normalize/vendor.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..");
const schema = buildSchemaIndex(
  loadSchemaFiles(path.join(here, "..", "schema-fixture"))
);

const jsCtx = (code, manifest = {}) => ({
  jsSources: parsed([{ file: "f.js", code, lineOffset: 0, inline: false }]),
  artifact: { files: new Map(), manifest: manifestOf(manifest) },
  schema,
  options: {},
});

// ctx whose addon.files is a path->content map (for the file-level bundled /
// obfuscated checks, which read raw file bytes rather than parsed sources). The
// vendored set is resolved deterministically, as the review does.
const filesCtx = (files, { libs = [] } = {}) => {
  const addon = {
    files: new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])),
  };
  const manifest = readVendorDeclarations(addon).resolved;
  addon.vendor = { set: new Set(manifest.map((e) => e.path)), manifest };
  // `libs`: file keys whose raw hash is registered as a known library, so the
  // hash-based classifier tags them `library` (and names them).
  const libraryHashes = new Map(
    libs.map((f) => [
      rawSha256(addon.files.get(f)),
      { name: "demolib", version: "1.0.0" },
    ])
  );
  addon.bundled = classifyBundled(addon, { libraryHashes });
  return { artifact: addon };
};

// Run a check with a fake ctx.note collector and return the recorded activity.
async function notesFrom(check, ctx) {
  const notes = [];
  // A note takes ONE argument for where it is - the locus its holder minted - so this
  // flattens it the way the feed reads it, and a test asserting on `file` still does.
  ctx.note = (at, item, verdict) =>
    notes.push({ file: at.file, item, verdict });
  const one = withManifest(ctx);
  // Serves both check shapes at once: a one-artifact check reads the fields directly, and
  // a check on `input: all` reads ctx.xpi - here this same ctx, the review having one
  // artifact. The note rides on both, since perArtifact copies the outer's onto it.
  await check.run({ ...one, xpi: one, sca: null });
  return notes;
}

// A check that reads the manifest.json and finds none accounts for its silence in the feed, and
// the two reasons are not interchangeable: no manifest.json at all, versus one that is there
// and will not parse. The reviewer reads that line to know what the submission looks like, so
// "did not parse" about a file that does not exist describes the wrong add-on. Neither case
// is this check's verdict - manifest-missing and manifest-invalid-json report those - which
// is why it stays a SKIPPED note and produces no finding.
// Production asks the SHAPE first (registry-schema.js, via assertEntries) and then the
// rules that read across entries - which check names which reason, and at what band.
const checkEarlyExit = (registry) => {
  assertEntries(registry, "t.yaml");
  assertEarlyExit(registry, "t.yaml");
};

test("a manifest-reading check names WHY there is no manifest, absent vs unparsable", async () => {
  const reasons = async (manifest) =>
    (await notesFrom(addonIconMissing, { artifact: { manifest } })).map(
      (n) => n.item
    );

  assert.deepEqual(await reasons(noManifest()), ["no manifest.json"]);
  assert.deepEqual(await reasons(manifestOf(null, "{ oops")), [
    "manifest did not parse",
  ]);
  // Silence either way: the verdict belongs to the dedicated checks.
  assert.deepEqual(
    (
      await addonIconMissing.run(
        withManifest({ artifact: { manifest: noManifest() } })
      )
    ).findings,
    []
  );
});

// ---- sync-xhr ----
// Only the explicit async=false third arg to open() is a synchronous XHR, and
// async=true and an omitted third arg (defaults to async) must not flag.
test("sync-xhr flags open(..., false), not async/omitted", async () => {
  assert.equal(
    (await syncXhr.run(withManifest(jsCtx(`x.open("GET", "/u", false);`))))
      .findings.length,
    1
  );
  assert.equal(
    (await syncXhr.run(withManifest(jsCtx(`x.open("GET", "/u", true);`))))
      .findings.length,
    0
  );
  assert.equal(
    (await syncXhr.run(withManifest(jsCtx(`x.open("GET", "/u");`)))).findings
      .length,
    0
  );
});

// ---- debugger ----
// Every shipped `debugger` is a question for a reader and none is a finding. The rows
// that matter are the CONDITIONAL ones: read an `if` as a config flag and the statement
// clears silently, so `if (message.author.includes("@")) { debugger; }` -
// which halts Thunderbird for any user who receives such a message - was reported to
// nobody. An enclosing `if` is a shape, not evidence about who can reach the statement.
test("debugger-statement raises every statement, conditional or not", async () => {
  const run = async (code) =>
    await debuggerStatement.run(allOf(withManifest(jsCtx(code))));
  for (const code of [
    `debugger;`,
    `function f() { doStuff(); debugger; }`,
    `for (const x of xs) { debugger; }`,
    `if (DEBUG) debugger;`,
    `if (config.debug) { debugger; }`,
    `if (x) {} else { debugger; }`,
    `if (message.author.includes("@")) { debugger; }`,
    `if (tab.id > 0) { for (const x of xs) { if (x) { debugger; } } }`,
  ]) {
    const out = await run(code);
    assert.deepEqual(out.findings, [], code);
    assert.equal(out.escalations.length, 1, code);
  }
});

// ---- async onMessage ----
// The events that matter are the ones the SCHEMA says answer with their listener's
// return value - they hand the listener a sendResponse and declare a return. So
// onMessage and onMessageExternal flag, while the near neighbour onConnect (a port,
// no return) and an ordinary event like tabs.onUpdated do not, however async their
// listener is. The finding names the event, so one message serves them all.
test("async-onmessage flags every event that answers with its return value", async () => {
  const items = async (code) =>
    (await asyncOnMessage.run(withManifest(jsCtx(code)))).findings.map(
      (f) => f.item
    );
  assert.deepEqual(
    await items(
      `browser.runtime.onMessageExternal.addListener(async (m) => {});`
    ),
    ["runtime.onMessageExternal"]
  );
  assert.deepEqual(
    await items(`messenger.runtime.onMessage.addListener(async (m) => {});`),
    ["runtime.onMessage"]
  );
  assert.deepEqual(
    await items(
      `browser.runtime.onUserScriptMessage.addListener(async (m) => {});`
    ),
    ["runtime.onUserScriptMessage"]
  );
  // Hands over a port and reads no return value: an async listener claims nothing.
  assert.deepEqual(
    await items(`browser.runtime.onConnect.addListener(async (p) => {});`),
    []
  );
  // An ordinary event, and a chain that merely ends in those names - neither
  // resolves to an event that answers, so neither is this check's business.
  assert.deepEqual(
    await items(`chrome.tabs.onUpdated.addListener(async (t) => {});`),
    []
  );
  assert.deepEqual(
    await items(`browser.foo.runtime.onMessage.addListener(async (m) => {});`),
    []
  );
  // Reaching PAST an event is not that event: resolution matches the longest known
  // prefix, so the path has to be the event itself or the report would name an API
  // that does not exist.
  assert.deepEqual(
    await items(
      `browser.runtime.onMessage.hasListener.addListener(async (m) => {});`
    ),
    []
  );
});

// Only an async callback on runtime.onMessage flags (it breaks sendResponse).
// A sync onMessage listener and an unrelated async addEventListener do not.
test("async-onmessage flags an async runtime.onMessage listener only", async () => {
  assert.equal(
    (
      await asyncOnMessage.run(
        withManifest(
          jsCtx(`browser.runtime.onMessage.addListener(async (m) => {});`)
        )
      )
    ).findings.length,
    1
  );
  assert.equal(
    (
      await asyncOnMessage.run(
        withManifest(
          jsCtx(`messenger.runtime.onMessage.addListener((m) => {});`)
        )
      )
    ).findings.length,
    0
  );
  assert.equal(
    (
      await asyncOnMessage.run(
        withManifest(jsCtx(`el.addEventListener("click", async () => {});`))
      )
    ).findings.length,
    0
  );
});

// sync-xhr / debugger-statement / async-onmessage are source-level coding-pattern
// checks: like code-sanity they skip non-authored (library / minified / vendored)
// code, so a library's own sync XHR, debugger, or async onMessage listener is not
// flagged. The same patterns in an authored file are still flagged.
test("sync-xhr / debugger / async-onmessage skip non-authored code", async () => {
  const body =
    `x.open("GET", "/u", false);\n` +
    `debugger;\n` +
    `browser.runtime.onMessage.addListener(async (m) => {});\n`;
  const code = body + "var a = 1;\n".repeat(200); // >1KB so it is classified
  const ctxFor = (file, lib = false) => {
    const artifact = {
      files: new Map([[file, Buffer.from(code)]]),
      manifest: manifestOf({}),
    };
    // A hash-identified library is classified so, as the review's classification does.
    artifact.bundled = classifyBundled(artifact, {
      libraryHashes: lib
        ? new Map([
            [rawSha256(Buffer.from(code)), { name: "lib", version: "1" }],
          ])
        : new Map(),
    });
    return {
      jsSources: parsed([{ file, code, lineOffset: 0 }]),
      artifact,
      schema,
    };
  };
  // A hash-identified library -> non-authored -> all three checks skip it. debugger
  // escalates rather than rejecting, so its silence is measured on the other array.
  const lib = ctxFor("vendor/lib.min.js", true);
  assert.equal((await syncXhr.run(withManifest(lib))).findings.length, 0);
  assert.equal(
    (await debuggerStatement.run(allOf(withManifest(lib)))).escalations.length,
    0
  );
  assert.equal(
    (await asyncOnMessage.run(withManifest(lib))).findings.length,
    0
  );
  // The same code, not a known library, is still reported by each.
  const app = ctxFor("src/app.js");
  assert.equal((await syncXhr.run(withManifest(app))).findings.length, 1);
  assert.equal(
    (await debuggerStatement.run(allOf(withManifest(app)))).escalations.length,
    1
  );
  assert.equal(
    (await asyncOnMessage.run(withManifest(app))).findings.length,
    1
  );
});

// ---- minimize host permissions ----
// Broad required host patterns (<all_urls> and *://*/*) are flagged, while a
// specific scoped origin like https://example.com/* is left alone.
test("minimize-host-permissions flags broad required host patterns only", async () => {
  const out = (
    await minimizeHostPermissions.run(
      withManifest(
        jsCtx("", {
          host_permissions: ["<all_urls>", "*://*/*", "https://example.com/*"],
        })
      )
    )
  ).findings;
  assert.equal(out.length, 2); // all_urls + *://*/*, but example.com is scoped
});

// ---- code sanity (ESLint) ----
// prefer-const is a style/fixable rule, not a review concern, so it is never
// flagged. no-undef is off too, so browser/messenger globals are never flagged.
test("code-sanity does not flag prefer-const or globals", async () => {
  const neverReassigned = `let x = 1;\nconsole.log(x);`;
  assert.equal(
    (await codeSanity.run(withManifest(jsCtx(neverReassigned)))).findings
      .length,
    0
  );

  // browser/messenger are not flagged as undefined (no-undef is disabled).
  const clean = (
    await codeSanity.run(
      withManifest(
        jsCtx(`const y = browser.runtime.id;\nmessenger.tabs.query({});`)
      )
    )
  ).findings;
  assert.equal(clean.length, 0);
});

// no-empty flags an empty block (e.g. an error-swallowing empty catch), but not
// an empty function body (which is no-empty-function's concern, not enabled). The
// rule runs whenever code-sanity runs - the --eslint gate is applied upstream at
// check selection (pipeline.js), not in the rule.
test("code-sanity flags an empty block, not an empty function body", async () => {
  const out = (
    await codeSanity.run(withManifest(jsCtx(`try { risky(); } catch (e) {}`)))
  ).findings;
  assert.equal(out.length, 1);
  assert.match(out[0].item, /no-empty/);
  assert.equal(
    (await codeSanity.run(withManifest(jsCtx(`const f = () => {};`)))).findings
      .length,
    0
  );
});

// Third-party / minified / obfuscated / VENDOR.md code is not linted (its
// findings are noise). The same code under an authored filename is.
test("code-sanity skips non-authored code, lints authored code", async () => {
  const redecl = "var a = 1;\n".repeat(200); // ~2KB, trips no-redeclare, short lines
  const ctxFor = (file, lib = false) => {
    const artifact = {
      files: new Map([[file, Buffer.from(redecl)]]),
      manifest: manifestOf({}),
    };
    // A hash-identified library is classified so, as the review's classification does.
    artifact.bundled = classifyBundled(artifact, {
      libraryHashes: lib
        ? new Map([
            [rawSha256(Buffer.from(redecl)), { name: "lib", version: "1" }],
          ])
        : new Map(),
    });
    return {
      jsSources: parsed([{ file, code: redecl, lineOffset: 0 }]),
      artifact,
    };
  };
  // A hash-identified library -> non-authored -> skipped entirely.
  assert.equal(
    (await codeSanity.run(withManifest(ctxFor("vendor/lib.min.js", true))))
      .findings.length,
    0
  );
  // Authored source of the same code is linted.
  assert.ok(
    (await codeSanity.run(withManifest(ctxFor("src/app.js")))).findings.length >
      0
  );
});

// ---- missing-library / obfuscated-code (shared bundled.js classifier) ----
// missing-library flags a bundled file whose CONTENT HASH matches a known library
// release (`libs`), skipping the developer's own code and VENDOR.md-declared
// files. A file the hash DB does not recognize - even a UMD-wrapper or a .min name
// - is not a library (only a content-hash match is the library signal).
test("missing-library flags hash-identified libraries, not undeclared/readable/VENDORed", async () => {
  const MIN = "a;".repeat(600);
  // Hash match -> flagged.
  assert.equal(
    (
      await missingLibrary.run(
        withManifest(
          filesCtx({ "vendor/x.min.js": MIN }, { libs: ["vendor/x.min.js"] })
        )
      )
    ).findings.length,
    1
  );
  // A UMD wrapper NOT in the hash DB -> not a library.
  const umd =
    "(function () { if (typeof exports === 'object' && typeof define === 'function') {} })();\n".repeat(
      40
    );
  assert.equal(
    (await missingLibrary.run(withManifest(filesCtx({ "lib/umd.js": umd }))))
      .findings.length,
    0
  );
  // Readable code -> not flagged.
  const readable = "function f(a) {\n  return a + 1;\n}\n".repeat(40);
  assert.equal(
    (await missingLibrary.run(withManifest(filesCtx({ "bg.js": readable }))))
      .findings.length,
    0
  );
  // A known library declared in VENDOR.md -> excluded before classification.
  const vendor =
    "vendor/x.min.js:\n - Version: 1.0\n - URL: https://unpkg.com/x@1.0.0/dist/x.min.js\n";
  assert.equal(
    (
      await missingLibrary.run(
        withManifest(
          filesCtx(
            { "VENDOR.md": vendor, "vendor/x.min.js": MIN },
            { libs: ["vendor/x.min.js"] }
          )
        )
      )
    ).findings.length,
    0
  );
});

// minified-code flags minified (but not obfuscated) NON-library code. A file the
// hash DB recognizes as a library is deferred to missing-library, obfuscated code
// to obfuscated-code, and readable code is left alone.
test("minified-code flags minified non-library JS only", async () => {
  // Minified line geometry: one long, dense line.
  const minified = "var a=1;b=2;c=3;d=4;".repeat(100) + "\n";
  assert.equal(
    (await minifiedCode.run(withManifest(filesCtx({ "bundle.js": minified }))))
      .findings.length,
    1
  );
  // The same bytes recognized as a known library -> missing-library's job.
  assert.equal(
    (
      await minifiedCode.run(
        withManifest(filesCtx({ "x.min.js": minified }, { libs: ["x.min.js"] }))
      )
    ).findings.length,
    0
  );
  // Readable code -> not flagged.
  const readable = "function f(a) {\n  return a + 1;\n}\n".repeat(40);
  assert.equal(
    (await minifiedCode.run(withManifest(filesCtx({ "bg.js": readable }))))
      .findings.length,
    0
  );
});

// obfuscated-code flags obfuscated NON-library code, and NOT a merely-minified
// file (that is minified-code's job). A file that is BOTH minified and obfuscated
// is reported here only (obfuscation is the stronger signal), so it never yields
// two findings.
test("obfuscated-code flags obfuscated JS, but minified-only routes elsewhere", async () => {
  // Array-replacement obfuscation on short lines: obfuscated (recognized by
  // structure), NOT minified-by-geometry.
  const obf =
    `var _0xarr = [${Array.from({ length: 60 }, (_, i) => `"item_${i}"`).join(", ")}];\n` +
    "function _0xget(i) { return _0xarr[i]; }\n" +
    Array.from({ length: 20 }, (_, i) => `console["log"](_0xget(${i}));`).join(
      "\n"
    );
  assert.equal(
    (await obfuscatedCode.run(allOf(withManifest(filesCtx({ "o.js": obf })))))
      .findings.length,
    1
  );
  assert.equal(
    (await minifiedCode.run(withManifest(filesCtx({ "o.js": obf })))).findings
      .length,
    0
  );
  // A merely-minified file is NOT obfuscated-code's concern.
  const minified = "var a=1;b=2;c=3;d=4;".repeat(100) + "\n";
  assert.equal(
    (
      await obfuscatedCode.run(
        allOf(withManifest(filesCtx({ "m.js": minified })))
      )
    ).findings.length,
    0
  );
  // The same obfuscation collapsed onto one dense line -> minified geometry AND
  // obfuscated -> obfuscated-code only (precedence), minified-code stays silent.
  const both =
    `var _0xa=[${Array.from({ length: 80 }, (_, i) => `"s${i}"`).join(",")}];` +
    "function _0xg(i){return _0xa[i];}" +
    Array.from({ length: 80 }, (_, i) => `console.log(_0xg(${i}));`).join("");
  assert.equal(
    (await obfuscatedCode.run(allOf(withManifest(filesCtx({ "b.js": both })))))
      .findings.length,
    1
  );
  assert.equal(
    (await minifiedCode.run(withManifest(filesCtx({ "b.js": both })))).findings
      .length,
    0
  );
});

// A revealing-module file - which the library recognizes, under a family that is not
// pinned because readable code has that shape too - is ordinary code: no finding, and
// nobody asked to look at it.
test("obfuscated-code ignores a match no pinned family made", async () => {
  // A revealing-module pattern over the 1024-byte floor: an IIFE-initialized
  // const referenced only as `Helper.method(...)`, the structure the unpinned
  // family applies no density guard to.
  const methods = Array.from(
    { length: 12 },
    (_, i) =>
      `  function step${i}(value) {\n` +
      `    const result = String(value || "").trim().toLowerCase();\n` +
      `    return result.length > ${i} ? result : "fallback${i}";\n` +
      `  }\n`
  ).join("");
  const returns = Array.from({ length: 12 }, (_, i) => `step${i}`).join(", ");
  const calls = Array.from(
    { length: 12 },
    (_, i) => `Helper.step${i}("x${i}");`
  ).join("\n");
  const unpinned = `const Helper = (() => {\n${methods}  return { ${returns} };\n})();\n${calls}\n`;

  const step = await obfuscatedCode.run(
    allOf(withManifest(filesCtx({ "app.js": unpinned })))
  );
  assert.equal(step.findings.length, 0);
  // Nothing escalated either. perArtifact returns both lanes on every path, so this is an
  // empty one rather than an absent one - the same thing to the orchestrator, which reads
  // `result?.escalations ?? []`.
  assert.deepEqual(step.escalations, []);
});

// vendor-vulnerable surfaces a vulnerability the OSV audit recorded for a
// hash-IDENTIFIED (undeclared) library too - it reads addon.vendor.vulnerabilities
// regardless of source. Such an entry carries an empty token (no declaration
// line), so the finding has no line and anchors at the bundled file - even if the
// file body happens to contain its own path. The OSV band still drives severity.
test("vendor-vulnerable surfaces an identified-library vulnerability, file-anchored", async () => {
  const file = "vendor/jquery.min.js";
  const ctx = {
    artifact: {
      files: new Map([
        // The path appears in a sourcemap comment - an empty token must still
        // yield no line (the guard must not fall back to a substring match).
        [file, Buffer.from(`var a=1;\n//# sourceMappingURL=${file}.map\n`)],
      ]),
      vendor: {
        vulnerabilities: [
          {
            name: "jquery",
            version: "1.7.2",
            ids: ["CVE-2020-11022"],
            severity: "high",
            fixed: ["3.5.0"],
            file,
            token: "", // no declaration line for an identified library
          },
        ],
      },
    },
  };
  const out = (await vendorVulnerable.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, file);
  assert.equal(out[0].item, "jquery");
  assert.ok(!out[0].loc); // no declaration line - anchored at the file
  assert.equal(out[0].severity, SEVERITY.ERROR); // high band -> error
});

// vendor-vulnerable-dev mirrors vendor-vulnerable for the SCA dev set: it reads
// addon.vendor.devVulnerabilities (populated only in SCA mode) and maps each to a
// finding, band-driven severity and all. A package.json dep anchors at its name.
test("vendor-vulnerable-dev surfaces a dev-dependency vulnerability", async () => {
  const ctx = {
    artifact: {
      files: new Map([
        [
          "package.json",
          Buffer.from('{"devDependencies":{"esbuild":"0.19.0"}}'),
        ],
      ]),
      vendor: {
        devVulnerabilities: [
          {
            name: "esbuild",
            version: "0.19.0",
            ids: ["CVE-2021-0002"],
            severity: "moderate",
            fixed: ["0.19.1"],
            file: "package.json",
            token: "esbuild",
          },
        ],
      },
    },
  };
  const out = (await vendorVulnerableDev.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].item, "esbuild");
  assert.equal(out[0].loc.line, 1); // anchored at the dep's declaration line
  assert.equal(out[0].severity, SEVERITY.WARNING); // moderate band -> warning
  assert.equal(out[0].data.fixed, "0.19.1");
});

// The prod set drives vendor-vulnerable, the dev set drives this check - so an
// empty dev set yields nothing.
test("vendor-vulnerable-dev yields nothing when devVulnerabilities is empty", async () => {
  const ctx = {
    artifact: { files: new Map(), vendor: { devVulnerabilities: [] } },
  };
  assert.deepEqual(
    (await vendorVulnerableDev.run(withManifest(ctx))).findings,
    []
  );
});

// ---- unparsable-file (static-analysis self-report) ----
// A file that failed to parse had every AST-based check skipped over it, so the parse
// error is reported with the parser's own wording. A source that parsed cleanly yields
// nothing. Severity is left unset - runChecks stamps the yaml entry's type ("info").
// Sources run through the extraction pass, the way every check receives them.
const extractedSources = (files) => {
  const sources = Object.entries(files).map(([file, code]) => ({
    file,
    code,
    lineOffset: 0,
    inline: false,
  }));
  runExtractionPass(sources);
  return sources;
};

test("unparsable-file flags parse failures", async () => {
  const jsSources = extractedSources({
    "broken.js": "function (",
    "ok.js": "1;",
  });
  const unparsable = (await unparsableFile.run(withManifest({ jsSources })))
    .findings;
  assert.equal(unparsable.length, 1);
  assert.equal(unparsable[0].file, "broken.js");
  assert.equal(unparsable[0].severity, null);
  // The "could not be parsed" wording lives in the registry. The check emits the
  // parser error as data.
  assert.match(unparsable[0].data.detail, /Unexpected token/);
});

// Code Babel parsed but could not walk is reported once, by unanalysable-file, at the line
// Babel named and in whichever artifact holds it - never also as "could not be parsed".
test("unanalysable-file reports a walk failure at its line, in each artifact", async () => {
  const xpi = withManifest({
    artifact: addonOf({}, ARTIFACT_XPI),
    jsSources: extractedSources({
      "bad.js": "const k = 1;\nconst k = 2;",
      "ok.js": "1;",
    }),
  });
  const sca = withManifest({
    artifact: addonOf({}, ARTIFACT_SCA),
    jsSources: extractedSources({
      "src/bad.js": "let a;\nlet a;",
      "src/broken.js": "function (",
    }),
  });
  assert.deepEqual(
    (await unanalysableFile.run(allOf([xpi, sca]))).findings.map((f) => [
      f.artifact,
      f.file,
      f.loc?.line,
      f.hint,
    ]),
    [
      [ARTIFACT_XPI, "bad.js", 2, "Identifier 'k' has already been declared."],
      [
        ARTIFACT_SCA,
        "src/bad.js",
        2,
        "Identifier 'a' has already been declared.",
      ],
    ]
  );
  assert.deepEqual(
    (await unparsableFile.run(sca)).findings.map((f) => f.file),
    ["src/broken.js"],
    "the file Babel could not parse at all stays unparsable-file's"
  );
});

// A <script> body the page declares as data is never run, so a redeclaration in it rejects
// nothing.
test("unanalysable-file skips a script body the page declares as data", async () => {
  const [template] = extractedSources({ "page.html": "let q;\nlet q;" });
  template.declaredJs = false;
  const ctx = withManifest({ jsSources: [template] });
  assert.deepEqual((await unanalysableFile.run(allOf(ctx))).findings, []);
});

// The eslint gate (conditionEligible): code-sanity runs under `when: eslint`, so it loads
// ONLY with the --eslint flag. Gated in loadChecks, before the import, so the eslint dependency is not
// pulled in when the check will not run.
test("code-sanity is gated by the --eslint flag", async () => {
  const off = allChecks(await loadChecks(loadRegistry()));
  assert.equal(
    off.some((c) => c.id === "code-sanity"),
    false
  );
  const on = allChecks(
    await loadChecks(loadRegistry(), { facts: checkFacts({ eslint: true }) })
  );
  assert.equal(
    on.some((c) => c.id === "code-sanity"),
    true
  );
});

// The SCA mode gate: the build and dependency checks read the archive, so their route
// (modeEligible) keeps them to a source review, and the other routes run in both modes.
// Only the two XPI lock checks carry `when: NOT sca` (conditionEligible), and the condition
// is there for a check that genuinely cannot run on a source archive - never to exempt a
// source archive's declared files from review, which a declaration nothing verified cannot
// buy.
test("where a check runs: the route says it, or the condition says what a route cannot", async () => {
  const checks = await everyCheck(loadRegistry());
  const by = (id) => checks.find((x) => x.id === id);
  // Read the ANSWER, not one field: an input whose artifact exists only in a source
  // review already says "SCA only", and nothing is declared beside it to disagree with.
  // Both gates the review asks, in both modes.
  const runsIn = (id) => {
    const c = by(id);
    return [true, false].map(
      (sca) => modeEligible(c, sca) && conditionEligible(c, checkFacts({ sca }))
    );
  };
  const SCA_ONLY = [true, false];
  const XPI_ONLY = [false, true];
  const BOTH = [true, true];

  // Said by the ROUTE: the archive is the artifact these read, and an XPI review has none.
  for (const id of [
    "build-review",
    "build-not-reproduced",
    "build-fails",
    "build-registry-redirect",
    "lock-foreign-source",
    "build-lifecycle-hook",
    "committed-node-modules",
    "committed-build-artifact",
    "sca-invalid-symlink",
    "sca-package-file-missing",
    "sca-package-file-invalid",
    "sca-lock-file-missing",
    "sca-lock-file-invalid",
    "sca-lock-file-multiple",
    "unpopular-source-dependency",
    "vendor-vulnerable-dev",
    "vendor-vulnerable-indirect",
    "vendor-vulnerable-indirect-dev",
  ]) {
    assert.equal(by(id).input, "sca", `${id} reads the archive`);
    assert.equal(
      by(id).sca,
      undefined,
      `${id} declares no gate beside its route`
    );
    assert.deepEqual(runsIn(id), SCA_ONLY, id);
  }

  // Said by the CONDITION, because no route says "the built XPI, only when it is the review
  // target": `input: xpi` is analysed in both modes. The pinnability requirement is worded
  // per submission type, so its XPI half must NOT run on a source archive, which asks the
  // same question of the tree it installs instead. Two checks, because a range with no lock
  // and a range the committed lock does not cover have different remedies.
  assert.deepEqual(
    checks.filter((c) => c.when).map((c) => c.id),
    [
      "experiment-manual-review",
      "xpi-lock-file-missing",
      "xpi-lock-file-invalid",
      "build-review",
      "build-reproduces-xpi",
      "build-not-reproduced-confirm",
      "build-unsafe",
      "native-messaging",
      "suitability-for-listing",
      "missing-english-atn-localization",
      "missing-atn-description",
      "missing-atn-theme-description",
      "missing-payment-disclosure",
      "icon-trademark-imitation",
      "unacceptable-listing-content",
    ]
  );
  // A listing that says the submission is a theme has its description judged by the theme's
  // own check, which asks for no screenshot. Every other listing by missing-atn-description.
  // Exactly one of the two runs, in either mode, wherever a listing was read.
  for (const listingTheme of [false, true]) {
    for (const sca of [false, true]) {
      assert.deepEqual(
        ["missing-atn-description", "missing-atn-theme-description"].filter(
          (id) =>
            conditionEligible(
              by(id),
              checkFacts({ sca, listing: true, "listing-theme": listingTheme })
            )
        ),
        [
          listingTheme
            ? "missing-atn-theme-description"
            : "missing-atn-description",
        ],
        `theme ${listingTheme}, sca ${sca}`
      );
    }
  }
  // The Experiment review is asked only of an Experiment that is not a published draft, in
  // either mode: a draft is the published code, or experiment-modified reports it.
  for (const customExperiment of [false, true]) {
    for (const sca of [false, true]) {
      assert.equal(
        conditionEligible(
          by("experiment-manual-review"),
          checkFacts({ sca, "custom-experiment": customExperiment })
        ),
        customExperiment,
        `custom ${customExperiment}, sca ${sca}`
      );
    }
  }
  // The listing checks the agent settles run only where a listing was read. Where none was,
  // their manual-checks twins put each question to the reviewer instead, and exactly then.
  const LISTING_TWINS = {
    "missing-english-atn-localization":
      "missing-english-atn-localization-manual",
    "missing-atn-description": "missing-atn-description-manual",
    "icon-trademark-imitation": "icon-trademark-imitation-manual",
    "unacceptable-listing-content": "unacceptable-listing-content-manual",
    "suitability-for-listing": "suitability-for-listing-manual",
  };
  const registry = loadRegistry();
  for (const listing of [false, true]) {
    for (const sca of [false, true]) {
      const facts = checkFacts({ sca, listing });
      const twins = new Set(
        registry.manualChecks({ sca }, facts).map((m) => m.ruleId)
      );
      for (const [id, twin] of Object.entries(LISTING_TWINS)) {
        assert.equal(conditionEligible(by(id), facts), listing, id);
        assert.equal(twins.has(twin), !listing, twin);
      }
      // The payment question splits on whether the listing records its flag: the agent acts
      // on a recorded one, and the twin asks the reviewer about any other, exactly then.
      for (const listingPaymentKnown of listing ? [false, true] : [false]) {
        const paymentFacts = checkFacts({
          sca,
          listing,
          "listing-payment-known": listingPaymentKnown,
        });
        assert.equal(
          conditionEligible(by("missing-payment-disclosure"), paymentFacts),
          listingPaymentKnown
        );
        assert.equal(
          registry
            .manualChecks({ sca }, paymentFacts)
            .some((m) => m.ruleId === "missing-payment-disclosure-manual"),
          !listingPaymentKnown
        );
      }
      // The native messaging question is raised only where the permission is declared: by
      // the agent where a listing was read, and by the twin otherwise, exactly then.
      for (const nativeMessagingDeclared of [false, true]) {
        const nmFacts = checkFacts({
          sca,
          listing,
          "native-messaging-declared": nativeMessagingDeclared,
        });
        assert.equal(
          conditionEligible(by("native-messaging"), nmFacts),
          listing
        );
        assert.equal(
          registry
            .manualChecks({ sca }, nmFacts)
            .some((m) => m.ruleId === "native-messaging-manual"),
          !listing && nativeMessagingDeclared
        );
      }
      // The fork question is asked plain in every review, and the check that asks about each
      // name match runs in every review too, listing or not.
      const forkFacts = checkFacts({ sca, listing });
      assert.equal(
        conditionEligible(by("forked-add-on-candidates"), forkFacts),
        true
      );
      assert.equal(
        registry
          .manualChecks({ sca }, forkFacts)
          .some((m) => m.ruleId === "forked-add-on"),
        true
      );
      // A listing the site showed to have no icon of its own has nothing to imitate: neither
      // the agent nor the reviewer is asked about the icon.
      if (listing) {
        const noIcon = checkFacts({ sca, listing, "listing-no-icon": true });
        assert.equal(
          conditionEligible(by("icon-trademark-imitation"), noIcon),
          false
        );
        assert.equal(
          registry
            .manualChecks({ sca }, noIcon)
            .some((m) => m.ruleId === "icon-trademark-imitation-manual"),
          false
        );
      }
    }
  }
  assert.deepEqual(runsIn("xpi-lock-file-missing"), XPI_ONLY);
  assert.deepEqual(runsIn("xpi-lock-file-invalid"), XPI_ONLY);
  // The build questions split every source review by the reviewer's build decision in the
  // build check and by what came of the agent's build there: build-review where nobody
  // decided (a plain report, or an agent review with a build-guard check off),
  // build-reproduces-xpi where they held the build safe and built it themselves,
  // build-not-reproduced-confirm where the agent's build did not match or failed, and
  // build-unsafe where they held it unsafe. At most one runs, none where the agent's build
  // matched (the linter answered the question itself), and none where the reviewer skipped
  // the build of a vulnerable lock.
  const questions = [
    "build-review",
    "build-reproduces-xpi",
    "build-not-reproduced-confirm",
    "build-unsafe",
  ];
  const safe = { "build-judged": true, "build-safe": true };
  for (const [name, decision, asked] of [
    ["nobody decided", {}, "build-review"],
    ["self-build", safe, "build-reproduces-xpi"],
    [
      "agent built, no match",
      { ...safe, "build-attempted": true },
      "build-not-reproduced-confirm",
    ],
    [
      "agent built, match",
      { ...safe, "build-attempted": true, "build-reproduced": true },
      null,
    ],
    [
      "held unsafe",
      { "build-judged": true, "build-safe": false },
      "build-unsafe",
    ],
    // Nobody builds a vulnerable lock the reviewer skipped, so no build question is raised.
    [
      "skipped for vulnerabilities",
      { ...safe, "vulnerable-build-skipped": true },
      null,
    ],
  ]) {
    const facts = checkFacts({ sca: true, ...decision });
    assert.deepEqual(
      questions.filter((id) => conditionEligible(by(id), facts)),
      asked ? [asked] : [],
      name
    );
  }

  // Neither: these run in both modes. minified-code because a minified file is
  // non-authored and rejected whether it ships in a built XPI or sits in a source
  // submission's source. The vendor/library family because a source archive may carry its
  // own VENDOR file, verified the same way (verifyVendorDeclarations), and the CDN/hash
  // identification runs on the source too. unused-files because it describes the shipped
  // XPI (dead files the build ships), like bundled-files / minimize-WAR.
  for (const id of [
    "minified-code",
    "untrusted-minified-library",
    "untrusted-library",
    "vendor-modified",
    "unpinned-vendor-source",
    "unused-files",
    "unsupported-dependency",
    "eval-call",
    "unknown-api",
  ]) {
    assert.equal(by(id).when, null, id);
    assert.deepEqual(runsIn(id), BOTH, id);
  }
});

// The build question is worded by the check that raises it (the check facts, from the
// pipeline's selection) and answered with the values the `built` phase offers (the loop's
// build result fact). Both are read off the same build results in two places, so for every
// build the reviewer held safe they must name the same build: the self-build question with
// the self-build answers, the confirmation with the override, and neither where the agent's
// build matched. A failed rescue pairs like any agent build, though `built` skips it as
// unbuildable.
test("the build question and its answers name the same build", () => {
  const registry = loadRegistry();
  const built = registry.llmPhases().phases.find((p) => p.name === "built");
  const questions = ["build-reproduces-xpi", "build-not-reproduced-confirm"];
  const AGENT = ["not-reproduced", "fails", "override"];
  for (const [name, build, asked, values] of [
    [
      "self-build",
      { safe: true, result: null, match: null },
      "build-reproduces-xpi",
      ["reproduces", "not-reproduced", "fails"],
    ],
    [
      "agent built, no match",
      { safe: true, result: "built", match: "no match" },
      "build-not-reproduced-confirm",
      AGENT,
    ],
    [
      "agent build failed",
      { safe: true, result: "failed", match: null },
      "build-not-reproduced-confirm",
      AGENT,
    ],
    [
      "rescue failed",
      { safe: true, result: "rescue-failed", match: null },
      "build-not-reproduced-confirm",
      AGENT,
    ],
    [
      "rescue did not reproduce the XPI",
      { safe: true, result: "rescue-mismatch", match: null },
      "build-not-reproduced-confirm",
      AGENT,
    ],
    [
      "agent built, match",
      { safe: true, result: "built", match: "match" },
      null,
      null,
    ],
  ]) {
    const facts = checkFacts(
      selectionOf({}, { mode: { sca: true } }, build).facts
    );
    assert.deepEqual(
      questions.filter((id) =>
        conditionEligible(registry.checkEntry(id), facts)
      ),
      asked ? [asked] : [],
      name
    );
    if (values) {
      const fact = buildResultFact({ build });
      assert.deepEqual(
        valuesOf(built, { [fact]: true }).map((v) => v.value),
        values,
        name
      );
    }
  }
});

// A check's section is DERIVED from who it wrote its question for, so this pins both ends
// at once: the whole map, and that each id in it authors the wording its section implies.
// Asked of the loaded checks, because `section` is what the orchestrator actually stamps
// onto a case - reading the yaml back would only restate the derivation.
test("every escalating check lands in the section its reader implies", async () => {
  const registry = loadRegistry();
  const checks = await everyCheck(registry, { eslint: true });
  const bySection = {};
  const authored = (id, key) => {
    const text = registry.checkEntry(id)?.[key];
    return typeof text === "string" && text !== "";
  };
  for (const c of checks) {
    if (c.section) (bySection[c.section] ??= []).push(c.id);
    // Every escalation has a text a person can be asked, whatever its section - that is
    // what lets a review with no agent in it put all of them to a reviewer.
    assert.equal(
      Boolean(c.section),
      authored(c.id, "instructions") ||
        authored(c.id, "instructions-for-human"),
      `${c.id}: a section and a human wording imply each other`
    );
    // And a code-review section means, exactly, that an agent has something to read.
    assert.equal(
      c.section === "code-review",
      authored(c.id, "instructions") || authored(c.id, "instructions-for-llm"),
      `${c.id}: code-review iff the check authors wording for an agent`
    );
  }
  for (const k of Object.keys(bySection)) bySection[k].sort();
  assert.deepEqual(bySection, {
    "code-review": [
      "build-lifecycle-hook",
      "build-modifies-code",
      "data-exfiltration",
      "debugger-statement",
      "experiment-unknown-api",
      "forked-add-on-candidates",
      "icon-trademark-imitation",
      "minimize-web-accessible-resources",
      "missing-atn-description",
      "missing-atn-theme-description",
      "missing-english-atn-localization",
      "missing-english-localization",
      "missing-payment-disclosure",
      "native-messaging",
      "privacy-policy",
      "remote-eval",
      "remote-resources",
      "shipped-icon-trademark-imitation",
      "strict-min-version-api",
      "suitability-for-listing",
      "trademark-thunderbird-locale",
      "unacceptable-listing-content",
      "unacceptable-package-content",
      "unknown-api",
      "unreviewed-source",
      "unused-files",
      "unused-permission",
      "wasm-module",
      "wasm-runtime-code",
      "wasm-source-unreadable",
    ],
    "manual-review": [
      "build-not-reproduced-confirm",
      "build-reproduces-xpi",
      "build-review",
      "experiment-manual-review",
      "trademark-thunderbird-name",
      "vendored-remote-resources",
    ],
  });
});

// Severity is the ONE thing that decides whether a finding rejects a submission, and
// the JSON report is an upload filter that can auto-reject before a human sees it. It
// is observable only through a rendered report, and eight checks fire in no fixture - so
// demoting one of those from error to info changed nothing anywhere in this suite.
// This pins the whole map: a flipped severity, or a new check landing in the wrong
// band, trips here rather than silently softening a reject.
//
// The registry also NEVER defaults it (loadChecks throws on a missing severity), so an
// entry cannot acquire a band by omission - the assertion below is the declared value.
// `none` is the band for a check that emits no findings: it has nothing to report at, and
// runOneCheck refuses a finding from one, so nothing can reach the upload filter at a
// severity nobody chose. WHERE such a check's cases are listed follows from a separate
// declaration - the reader it authored wording for - pinned by its own test.
test("every check's severity is pinned to its band", async () => {
  // eslint: true so the opt-in code-sanity check is loaded and pinned like the rest.
  const checks = await everyCheck(loadRegistry(), { eslint: true });
  const actual = {};
  for (const c of checks) (actual[c.severity] ??= []).push(c.id);
  for (const k of Object.keys(actual)) actual[k].sort();
  // No `none` key: every check that escalates declares the band a reported case carries.
  // The value still exists for a check that emits nothing at all, and runOneCheck still
  // refuses a finding from one - it simply has no entry today.
  assert.deepEqual(actual, {
    error: [
      "background-module",
      "background-page-module",
      "build-fails",
      "build-lifecycle-hook",
      "build-modifies-code",
      "build-not-reproduced",
      "build-not-reproduced-confirm",
      "build-registry-redirect",
      "build-reproduces-xpi",
      "build-review",
      "build-unsafe",
      "bundled-files",
      "committed-build-artifact",
      "committed-node-modules",
      "core-symbol-in-webext",
      "csp-local-script-source",
      "csp-unsafe-eval",
      "csp-unsafe-inline",
      "data-exfiltration",
      "debugger-statement",
      "default-locale-missing",
      "default-locale-unused",
      "eval-call",
      "experiment-manual-review",
      "experiment-missing-strict-max-version",
      "experiment-modified",
      "experiment-not-allowed",
      "experiment-overrides-api",
      "experiment-schema-invalid",
      "experiment-unknown-api",
      "forked-add-on-candidates",
      "function-constructor",
      "icon-trademark-imitation",
      "locale-messages-invalid",
      "lock-foreign-source",
      "lockfile-injection",
      "manifest-invalid-json",
      "manifest-missing",
      "manifest-missing-key",
      "manifest-unknown-permission",
      "manifest-version-mismatch",
      "minified-code",
      "missing-manifest-key",
      "missing-permission",
      "multiple-vendor-files",
      "obfuscated-code",
      "remote-eval",
      "remote-resources",
      "sca-invalid-symlink",
      "sca-lock-file-invalid",
      "sca-lock-file-missing",
      "sca-lock-file-multiple",
      "sca-package-file-invalid",
      "sca-package-file-missing",
      "sca-xpi-fully-included-in-archive",
      "shipped-icon-trademark-imitation",
      "strict-max-version-api",
      "strict-min-version-api",
      "string-timer",
      "suitability-for-listing",
      "sync-xhr",
      "theme-experiment-missing-strict-max-version",
      "trademark-thunderbird-locale",
      "trademark-thunderbird-name",
      "trademark-violation",
      "unacceptable-package-content",
      "unanalysable-file",
      "unknown-api",
      "unpinned-vendor-source",
      "unpopular-source-dependency",
      "unrecognized-file-type",
      "unreviewed-source",
      "unsupported-dependency",
      "untrusted-minified-library",
      "update-url",
      "vendor-ambiguous-source",
      "vendor-modified",
      "vendor-unparseable",
      "vendor-vulnerable-dev",
      "vendor-vulnerable-indirect",
      "vendor-vulnerable-indirect-dev",
      "vendored-remote-resources",
      "wasm-module",
      "wasm-runtime-code",
      "wasm-source-unreadable",
      "xpi-lock-file-invalid",
      "xpi-lock-file-missing",
    ],
    warning: [
      "async-onmessage",
      "cleartext-transmission",
      "minimize-web-accessible-resources",
      "missing-english-localization",
      "missing-vendor-file",
      "mistyped-manifest-value",
      "non-experiment-strict-max-version",
      "privacy-policy",
      "sca-xpi-declares-vendoring",
      "unused-files",
      "unused-permission",
    ],
    info: [
      "addon-icon-missing",
      "code-sanity",
      "deprecated-api",
      "find-lib-on-cdn",
      "minimize-host-permissions",
      "missing-english-atn-localization",
      "missing-library",
      "sca-dependencies-changed",
      "sca-not-needed",
      "unparsable-file",
      "unrecognized-manifest-key",
      "unsafe-html",
      "untrusted-library",
      "vendor-vuln-unknown",
    ],
    auto: ["banned-library", "vendor-vulnerable"],
    // Blocks the review without rejecting the add-on - the fix is on the ATN listing,
    // so no rebuild would help. Resolves to error only alongside a real one.
    "hold-or-error": [
      "missing-atn-description",
      "missing-atn-theme-description",
      "missing-payment-disclosure",
      "native-messaging",
      "unacceptable-listing-content",
    ],
  });
});

// The band cannot be acquired implicitly: an entry that omits severity is a registry
// mistake, not a request for the strictest value, so reading the registry refuses it by
// name - whatever this run was told to check.
test("a check entry with no severity is refused", async () => {
  const reg = new Registry({
    "deterministic-phase": [
      {
        title: "X",
        check: "sync-xhr",
        input: "source",
        "llm-verification": true,
      },
    ],
  });
  assert.throws(() => assertEntries(reg, "t.yaml"), /authors no `severity`/);
});

// A check authors a `sweep-instruction` for a blind spot it cannot close by naming more
// cases - an enumerated set of transmission APIs says nothing about a sender it does not
// list. What a reader finds there is filed AS that check, so the set of checks asking is
// pinned here for the same reason the severity and escalation maps above are: one landing
// on the wrong check, or lost to a yaml typo, is invisible in every other test.
test("the checks that sweep their own blind spot are exactly these", async () => {
  const reg = loadRegistry();
  assert.deepEqual(
    reg.sweepInstructions().map((s) => [s.check, s.severity, s.artifact]),
    [
      // A check on a single-artifact route leaves the tree to that route - `null` here,
      // filled in by preSweepOf. A check on `input: all` names its own, and contributes
      // one of these per instruction it authors.
      ["build-modifies-code", "error", null],
      ["cleartext-transmission", "warning", null],
      ["privacy-policy", "warning", null],
      ["data-exfiltration", "error", null],
      ["unacceptable-package-content", "error", null],
      ["shipped-icon-trademark-imitation", "error", null],
    ]
  );
  // Every one of them can actually receive what its sweep finds: a band to stamp the case
  // with - a finding where the check does not escalate, an escalation where it does - and a
  // response with no placeholder, since a swept case carries no `item` or `data` to fill one.
  for (const s of reg.sweepInstructions()) {
    assert.ok(s.severity, `${s.check} has a band`);
    assert.ok(
      !(reg.checkEntry(s.check).response ?? "").includes("{{"),
      `${s.check} response takes no placeholder`
    );
  }
  assert.deepEqual(reg.sweepTargets("eval-call"), []);
});

// The three things that must hold for a sweep instruction to be fileable are config, so
// they fail at LOAD time rather than when an addition first arrives - which may be never.
// Every entry is addressed by its `check` id - a finding carries only a ruleId, and that is
// how it reaches its severity, its response and its wording. An entry without one is a
// check that never runs, or, in manual-checks, a to-do printed in every review that no
// verdict can name and no reviewer can settle. Asked of the RAW lists, because the union a
// ruleId resolves against drops such an entry before anything can complain about it.
test("an entry that authors no check id is refused", async () => {
  const bad = (mutate, re) => {
    const registry = loadRegistry();
    mutate(registry.doc);
    assert.throws(() => assertEntries(registry, "t.yaml"), re);
  };
  for (const section of ["deterministic-phase", "manual-checks"]) {
    bad(
      (doc) => doc[section].push({ title: "Nameless", severity: "error" }),
      new RegExp(`${section} entry \\d+ \\("Nameless"\\) authors no \`check\``)
    );
    bad(
      (doc) =>
        doc[section].push({ title: "Blank", check: "  ", severity: "error" }),
      /missing or empty `check`/
    );
    bad((doc) => doc[section].push("nope"), /is not a mapping/);
  }
  // The shipped registry names every one of them.
  assertEntries(loadRegistry(), "assets/registry.yaml");
});

// A `default-note` stands in for the list a reporter did not write, so it must be prose,
// never empty. Asked over allEntries() - the set checkEntry() indexes and defaultNote()
// reads - because the two lists that set spans are exactly what a per-list walk misses: a
// manual-checks entry has no rule module, so a walk over the linked checks never sees one.
test("a default-note must be prose, in either list", async () => {
  const rule = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    ...extra,
  });
  const manual = (extra) => ({
    title: "Y",
    check: "testing-information",
    severity: "error",
    input: "none",
    instructions: "answer it",
    ...extra,
  });
  const bad = (doc, re) =>
    assert.throws(
      () => assertEntries(new Registry(doc), "t.yaml"),
      re,
      JSON.stringify(doc)
    );

  // Prose, in both lists.
  for (const note of ["  ", "", 5]) {
    bad(
      {
        "deterministic-phase": [
          rule({ "instructions-for-human": "i", "default-note": note }),
        ],
      },
      /missing or empty `default-note`/
    );
    bad(
      { "manual-checks": [manual({ "default-note": note })] },
      /missing or empty `default-note`/
    );
  }

  // WHO the case was put to is not asked. The marker is consulted only for a case that
  // was REPORTED, which an agent can do as well as a reviewer, so every shape that can
  // report one may carry it - including a check screened by an agent, and one that lists
  // no case of its own at all.
  assertEntries(
    new Registry({
      "deterministic-phase": [
        rule({ "instructions-for-human": "i", "default-note": "- ..." }),
        rule({
          check: "eval-call",
          "llm-verification": true,
          instructions: "i",
          "settle-verbs": ["reported", "cleared"],
          "default-note": "- ...",
        }),
        rule({ check: "unsafe-html", "default-note": "- ..." }),
      ],
      "manual-checks": [manual({ "default-note": "- ..." })],
    }),
    "t.yaml"
  );
});

// Every vocabulary in the registry, not just the entry sections': a typo'd key inside a
// prompt drops that one instruction, and a typo'd SECTION name drops the whole list from
// every review. Asked of the real file, mutated, because a synthetic registry cannot show
// that the shape describes what actually ships.
test("the shape pass closes every vocabulary the registry has", async () => {
  const bad = (mutate, re, label) => {
    const r = loadRegistry();
    mutate(r.doc);
    assert.throws(() => assertEntries(r, "t.yaml"), re, label);
  };
  const phase = (doc, name) =>
    doc["llm-phases"].phases.find((p) => p.name === name);

  bad(
    (d) => (d["llm-manual-review-choices"][0].bogus = 1),
    /authors `bogus`, which nothing reads/,
    "a review-choice entry"
  );
  bad(
    (d) => (d["llm-phases"].bogus = "x"),
    /llm-phases authors `bogus`/,
    "llm-phases top level"
  );
  bad(
    (d) => (phase(d, "verify").bogus = 1),
    /phases` entry \d+ .* authors `bogus`/,
    "a phase"
  );
  bad(
    (d) => (phase(d, "settle")["verb-prose"].reported.bogus = 1),
    /`verb-prose` `reported` authors `bogus`/,
    "a verb-prose entry"
  );
  bad(
    (d) => (d["llm-sca-review-prompt"].bogus = "x"),
    /llm-sca-review-prompt authors `bogus`/,
    "the SCA prompt"
  );
  bad(
    (d) => (d["review-early-exit"].bogus = "x"),
    /review-early-exit authors `bogus`/,
    "the early-exit block"
  );
  // The near miss is named wherever the key was authored, not only in an entry section.
  bad(
    (d) => (d["llm-phases"].preamle = "x"),
    /did you mean `preamble`\?/,
    "a near miss in a prompt"
  );

  // A section nobody declared: everything in it would be ignored, so the whole list is
  // dropped from every review and nothing else could ever notice.
  const stray = loadRegistry();
  stray.doc["llm-phase"] = {};
  assert.throws(
    () => assertEntries(stray, "t.yaml"),
    /the section `llm-phase` is not one this review reads/
  );
});

// What the real file proves and a synthetic one would not: an EMPTY value is an authored
// answer in three places, so a shape that refused it would refuse the registry it
// describes.
test("the shape pass accepts the emptiness the registry authors", async () => {
  const ok = (mutate, label) => {
    const r = loadRegistry();
    mutate(r.doc);
    assert.doesNotThrow(() => assertEntries(r, "t.yaml"), label);
  };
  const phase = (doc, name) =>
    doc["llm-phases"].phases.find((p) => p.name === name);
  // The shipped registry authors all three already. These say so out loud.
  assert.equal(phase(loadRegistry().doc, "spawn").intro, "");
  assert.deepEqual(phase(loadRegistry().doc, "spawn").verbs, []);
  assert.equal(phase(loadRegistry().doc, "spawn")["verb-prose"], undefined);
  // And a pass that words no verdict needs no verb-prose at all.
  ok((d) => delete phase(d, "ask")["verb-prose"], "a pass with no verb-prose");
});

// The SHAPE pass (src/checks/registry-schema.js): which keys each section accepts, what
// each holds, what it requires. The failure it exists for is the one nothing else could
// notice - an undeclared key is dropped downstream, so the entry reads as though it never
// asked, for as long as nobody looks.
test("the shape pass refuses a key no section declares, and names the near miss", async () => {
  const rule = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    response: "r",
    ...extra,
  });
  const manual = {
    title: "Y",
    check: "testing-information",
    severity: "error",
    input: "none",
    instructions: "answer it",
    response: "r",
  };
  const bad = (doc, re) =>
    assert.throws(
      () => assertEntries(new Registry(doc), "t.yaml"),
      re,
      JSON.stringify(doc)
    );
  const withRule = (extra) => ({
    "deterministic-phase": [rule(extra)],
    "manual-checks": [manual],
  });

  // Unknown, and the separator/case slips a yaml typo actually takes.
  bad(withRule({ bogus: 1 }), /authors `bogus`, which nothing reads\./);
  bad(withRule({ settle_verbs: ["cleared"] }), /did you mean `settle-verbs`\?/);
  // The two gates a check's `when:` replaced are refused as keys nothing reads.
  bad(
    withRule({ "skip-in-sca-review": true }),
    /authors `skip-in-sca-review`, which nothing reads\./
  );
  bad(withRule({ eslint: true }), /authors `eslint`, which nothing reads\./);
  bad(
    withRule({ "INSTRUCTIONS-FOR-LLM": "x" }),
    /did you mean `instructions-for-llm`\?/
  );
  // An edit away, not just a separator away - the typo the old code could not catch,
  // because a missing `severity` and a misspelt one read the same to it.
  bad(withRule({ sevrity: "error" }), /did you mean `severity`\?/);
  // The message lists what the section does accept, so the author can see the vocabulary.
  bad(withRule({ bogus: 1 }), /This section accepts: .*\bwhen\b/);

  // A route valid on a check, refused on a to-do item that runs nothing - the two shapes
  // declare `input` over their own vocabularies, so neither can borrow the other's.
  bad(
    {
      "deterministic-phase": [rule({})],
      "manual-checks": [{ ...manual, input: "source" }],
    },
    /has an invalid `input` .*expected one of: none/
  );
  // And the reverse: a check that runs cannot claim to read nothing.
  bad(
    {
      "deterministic-phase": [rule({ input: "none" })],
      "manual-checks": [manual],
    },
    /has an invalid `input` .*expected one of: source, xpi, sca, all/
  );

  // permission-prompts was reached by no assertion at all: an entry naming no
  // permissions was dropped from the token vocabulary in silence.
  bad(
    {
      "deterministic-phase": [rule({})],
      "manual-checks": [manual],
      "permission-prompts": [{ tokens: ["folder"] }],
    },
    /authors no `permissions`/
  );
  bad(
    {
      "deterministic-phase": [rule({})],
      "manual-checks": [manual],
      "permission-prompts": [{ permissions: "accountsRead", token: ["x"] }],
    },
    /did you mean `tokens`\?/
  );
  // A bare YAML number is a legitimate version bound - the loader coerces it.
  assert.doesNotThrow(() =>
    assertEntries(
      new Registry({
        "deterministic-phase": [rule({})],
        "manual-checks": [manual],
        "permission-prompts": [
          { permissions: "accountsRead", min_strict_version: 154 },
        ],
      }),
      "t.yaml"
    )
  );
});

// `settle-verbs` is the check's word on which answers an agent may give about its cases,
// and it is authored rather than derived: two checks with the same instruction keys can
// want different sets - one screening a question that stays a person's, one simply saying
// the same thing in two voices - and nothing in the keys tells those apart.
test("a screened check says which answers its cases accept", async () => {
  const rule = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    ...extra,
  });
  const bad = (extra, re) =>
    assert.throws(
      () =>
        assertEntries(
          new Registry({ "deterministic-phase": [rule(extra)] }),
          "t.yaml"
        ),
      re,
      JSON.stringify(extra)
    );

  // Required where an agent is asked, refused where none is.
  bad(
    { instructions: "i" },
    /authors wording for an agent but no `settle-verbs`/
  );
  bad(
    { "instructions-for-human": "i", "settle-verbs": ["reported", "cleared"] },
    /authors `settle-verbs` but no wording an agent can be handed/
  );

  // Shape, which the schema owns - and it tells the three apart: not a list at all, none
  // authored, or one of them blank.
  bad(
    { instructions: "i", "settle-verbs": "reported" },
    /non-list `settle-verbs`/
  );
  bad({ instructions: "i", "settle-verbs": [] }, /authors no `settle-verbs`/);
  bad(
    { instructions: "i", "settle-verbs": ["reported", ""] },
    /an empty-valued `settle-verbs`/
  );
  // A repeat is the one the schema cannot see - two of one verb is still a list of
  // non-empty strings, so it takes reading the list against itself.
  bad(
    { instructions: "i", "settle-verbs": ["reported", "reported"] },
    /invalid `settle-verbs`/
  );

  // One answer is not a judgement.
  bad(
    { instructions: "i", "settle-verbs": ["cleared"] },
    /one answer is not a judgement/
  );

  // And the verbs must be ones the settle phase offers - asked over the whole registry,
  // because the phase it narrows is not in a caller's one-section document.
  const doc = loadRegistry();
  const entry = doc.doc["deterministic-phase"].find(
    (e) => e.check === "unknown-api"
  );
  const keep = entry["settle-verbs"];
  entry["settle-verbs"] = ["reported", "withdrawn"];
  assert.throws(
    () => assertPhaseVerbSubsets(doc, "t.yaml"),
    /offers `withdrawn`, which the `settle` phase does not accept/
  );
  entry["settle-verbs"] = keep;
  assertPhaseVerbSubsets(doc, "t.yaml");
});

test("a sweep-instruction no finding could be filed for is refused", async () => {
  const entry = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    ...extra,
  });
  const bad = (doc, re) =>
    assert.throws(() => assertEntries(new Registry(doc), "t.yaml"), re);
  bad(
    { "deterministic-phase": [entry({ "sweep-instruction": "  " })] },
    /missing or empty `sweep-instruction`/
  );
  // `auto` leaves the band to each finding and `none` says the check emits none, so
  // neither has one to stamp an addition with.
  for (const severity of ["auto", "none"]) {
    bad(
      {
        "deterministic-phase": [
          entry({ severity, "sweep-instruction": "look for X" }),
        ],
      },
      /gives a reported case no band to carry/
    );
  }
  // An addition carries no item, so a placeholder would reach the developer literally.
  bad(
    {
      "deterministic-phase": [
        entry({
          "sweep-instruction": "look for X",
          response: "Remove {{item}}.",
        }),
      ],
    },
    /carries a {{placeholder}}/
  );
  // A swept row names a FILE, and `input: all` can carry two artifacts holding the same
  // relative paths - so the row has to say which tree it is in. Nothing downstream could
  // work it out: not the merge (it runs from a serialized state with no artifact left to
  // ask), and not the reader doing the sweeping, who has both trees open. So the flat
  // form, which leaves the artifact to the route, is refused on the one route that names
  // none - where it is authored, rather than crashing a pass later.
  bad(
    {
      "deterministic-phase": [
        entry({
          check: "sca-xpi-declares-vendoring",
          "llm-verification": true,
          input: "all",
          "sweep-instruction": "look for X",
        }),
      ],
    },
    /a route carrying every artifact cannot say which/
  );
  // And the mirror: on a route that DOES name its artifact, naming it again is a second
  // place to get it wrong, so the per-artifact form is refused there.
  for (const input of ["source", "xpi", "sca"]) {
    bad(
      {
        "deterministic-phase": [
          entry({
            check: input === "sca" ? "sca-lockfile-missing" : "sync-xhr",
            "llm-verification": true,
            input,
            "sweep-instruction-for-xpi": "look for X",
          }),
        ],
      },
      /this route already says which/
    );
  }
});

// The capability the flat form cannot have: one check, two trees, two independent
// requests. Each carries its own words and its own artifact, and they are adjacent and in
// a fixed order, because the report and every phase list them from this one walk.
test("an `input: all` check sweeps one tree per instruction it authors", async () => {
  const entry = (extra) => ({
    title: "X",
    check: "sca-xpi-declares-vendoring",
    "llm-verification": true,
    severity: "error",
    input: "all",
    ...extra,
  });
  const targets = (extra) => {
    const reg = new Registry({ "deterministic-phase": [entry(extra)] });
    assertEntries(reg, "t.yaml");
    return reg.sweepTargets("sca-xpi-declares-vendoring");
  };

  assert.deepEqual(
    targets({ "sweep-instruction-for-sca": "read the archive" }),
    [{ artifact: ARTIFACT_SCA, instruction: "read the archive" }]
  );
  assert.deepEqual(
    targets({
      "sweep-instruction-for-xpi": "read the XPI",
      "sweep-instruction-for-sca": "read the archive",
    }),
    [
      { artifact: ARTIFACT_XPI, instruction: "read the XPI" },
      { artifact: ARTIFACT_SCA, instruction: "read the archive" },
    ]
  );
  // A check with no blind spot authors none, on this route as on any other.
  assert.deepEqual(targets({}), []);

  // The flat form leaves the artifact to the route, which is why it reads as null here:
  // preSweepOf fills it in from the ctx the check ran on, the last place one exists.
  const reg = new Registry({
    "deterministic-phase": [
      {
        title: "X",
        check: "sync-xhr",
        "llm-verification": true,
        severity: "error",
        input: "source",
        "sweep-instruction": "look for X",
      },
    ],
  });
  assertEntries(reg, "t.yaml");
  assert.deepEqual(reg.sweepTargets("sync-xhr"), [
    { artifact: null, instruction: "look for X" },
  ]);
});

// A check's `when:` is a condition over the facts known before any check runs, in the
// syntax a prompt step's takes, and it is checked at load as a step's is: it parses, names
// only those facts, reads no loop value, and holds in some run. A check a build relies on
// carries none, since whether every such check runs decides `build-guarded`.
test("a check's condition is checked at load", () => {
  const rule = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    response: "r",
    ...extra,
  });
  const load = (extra) => () =>
    assertEntries(
      new Registry({ "deterministic-phase": [rule(extra)] }),
      "t.yaml"
    );
  load({ when: "NOT sca" })();
  load({ when: "eslint AND NOT sca" })();
  load({ when: "NOT build-judged" })();
  for (const [when, refused] of [
    ["NOT", /has a `when` that does not parse/],
    ["aborted", /is conditioned on `aborted`, which this prompt does not know/],
    ["llm-skip-manual", /is conditioned on `llm-skip-manual`/],
    ["value(built, unsafe)", /reads `value\(built, unsafe\)`/],
    ["sca AND NOT sca", /has a `when` that holds in no run/],
    ["eslint AND NOT eslint", /has a `when` that holds in no run/],
    ["llm-review", /is conditioned on `llm-review`/],
  ]) {
    assert.throws(load({ when }), refused, when);
  }
  assert.throws(
    load({ when: "sca", "build-guard": true }),
    /is a `build-guard` check and carries a `when`/
  );
});

// A check words its developer-facing response ONCE for both review modes (`response`) or
// ONCE PER mode (`response-for-xpi` and `response-for-sca`). The forms are exclusive: a
// mix leaves the entry unable to say which text a review prints, and the losing key rots.
test("a response worded per review mode is all-or-nothing, and never beside a base", async () => {
  const rule = (extra) => ({
    title: "X",
    check: "sync-xhr",
    "llm-verification": true,
    severity: "error",
    input: "source",
    ...extra,
  });
  const manual = (extra) => ({
    title: "Y",
    check: "testing-information",
    severity: "error",
    input: "none",
    instructions: "answer it",
    ...extra,
  });
  const bad = (doc, re) =>
    assert.throws(
      () => assertEntries(new Registry(doc), "t.yaml"),
      re,
      JSON.stringify(doc)
    );

  // Half a pair leaves the other mode with nothing to print - in both lists.
  for (const make of [rule, manual]) {
    const list = make === rule ? "deterministic-phase" : "manual-checks";
    bad(
      { [list]: [make({ "response-for-xpi": "x" })] },
      /a source code review has no wording/
    );
    bad(
      { [list]: [make({ "response-for-sca": "s" })] },
      /an XPI review has no wording/
    );
    // A mix: whichever key loses is prose no report can reach.
    bad(
      { [list]: [make({ response: "r", "response-for-sca": "s" })] },
      /never both ways/
    );
    bad(
      {
        [list]: [
          make({
            response: "r",
            "response-for-xpi": "x",
            "response-for-sca": "s",
          }),
        ],
      },
      /never both ways/
    );
  }

  // An entry takes any key without complaint, so a misspelling is caught by name.
  bad(
    { "deterministic-phase": [rule({ "response-for-sac": "s" })] },
    /authors `response-for-sac`, which nothing reads - did you mean `response-for-sca`\?/
  );

  // Prose, like every other authored text.
  for (const text of ["  ", "", 5]) {
    bad(
      {
        "deterministic-phase": [
          rule({ "response-for-xpi": text, "response-for-sca": "s" }),
        ],
      },
      /missing or empty `response-for-xpi`/
    );
  }

  // Absence already says false, so writing it says nothing twice.
  bad(
    { "deterministic-phase": [rule({ "review-downgrade": false })] },
    /which is what leaving it out already means/
  );

  // A check that runs in ONE mode has no use for the other's wording. Both directions: the
  // route says one (the archive exists in no XPI review), the condition the other.
  bad(
    {
      "deterministic-phase": [
        rule({
          input: "sca",
          "response-for-xpi": "x",
          "response-for-sca": "s",
        }),
      ],
    },
    /exists only in a source code review/
  );
  bad(
    {
      "deterministic-phase": [
        rule({
          when: "NOT sca",
          "response-for-xpi": "x",
          "response-for-sca": "s",
        }),
      ],
    },
    /runs only in an XPI review/
  );

  // A swept case carries no item, so neither wording may take a placeholder.
  bad(
    {
      "deterministic-phase": [
        rule({
          "sweep-instruction": "look for X",
          "response-for-xpi": "x",
          "response-for-sca": "Remove {{item}}.",
        }),
      ],
    },
    /its `response-for-sca` carries a {{placeholder}}/
  );

  // The three legal shapes: no response at all, one for both modes, one per mode.
  assertEntries(
    new Registry({
      "deterministic-phase": [
        rule({}),
        rule({ check: "eval-call", response: "r" }),
        rule({
          check: "inline-script-code",
          "llm-verification": true,
          "response-for-xpi": "x",
          "response-for-sca": "s",
        }),
      ],
      "manual-checks": [
        manual({ "response-for-xpi": "x", "response-for-sca": "s" }),
      ],
    }),
    "t.yaml"
  );
});

// The shipped-vs-review-target artifact is chosen in ONE place - runChecks routes
// each check to its artifact's context on the registry `input` (source = the review
// target, xpi = the built XPI). A check reads only ctx.artifact and the orchestrator
// hands it the correct one. No ctx field or helper exposes the other artifact, so
// the guarantee is structural (not a source scan). These tests pin the dangerous
// set and prove the routing reaches the escalation too.

// Every check declares a valid input, and the (rare, dangerous) input:xpi set is
// pinned to exactly the structure checks. A new or flipped check trips this test
// rather than silently reading the wrong artifact.
test("every check declares a valid input, and the input:xpi set is exactly the pinned structure checks", async () => {
  const checks = await everyCheck(loadRegistry());
  for (const c of checks) {
    assert.ok(
      c.input === "source" ||
        c.input === "xpi" ||
        c.input === "sca" ||
        c.input === "all",
      `check "${c.id}" has an invalid input ${JSON.stringify(c.input)}`
    );
  }
  // The cross-artifact route, pinned exhaustively for the same reason as input:xpi - it is
  // the ONE route that hands a check every artifact the review has, so a check joining it
  // is a deliberate decision, and `source` stays pinned by complement only while this set
  // is complete. Two kinds sit here: the submission-shape pair, which compares the
  // artifacts against each other, and a scan asked of each of them in turn (perArtifact).
  assert.deepEqual(
    checks
      .filter((c) => c.input === "all")
      .map((c) => c.id)
      .sort(),
    [
      "core-symbol-in-webext",
      "debugger-statement",
      "obfuscated-code",
      "sca-xpi-declares-vendoring",
      "sca-xpi-fully-included-in-archive",
      "unanalysable-file",
    ]
  );
  const xpi = checks
    .filter((c) => c.input === "xpi")
    .map((c) => c.id)
    .sort();
  // The ONLY checks that read the built XPI instead of the review target: the file /
  // _locales / reachability-structure checks, unused-permission (it judges whether a
  // declared permission is exercised in the SHIPPED bytes), unacceptable-package-content and
  // shipped-icon-trademark-imitation, which scan nothing themselves but must be able to
  // reach everything the package ships for what its sweep finds. Also here: the checks that
  // read NO artifact, only the shared records (ctx.manifest, ctx.experiments) - both are the
  // built XPI's, so the route is inert and xpi is the artifact they judge. The listing
  // checks read the ATN listing (ctx.listing) and the payment check the shipped code with it.
  // Extending this set is deliberate - update the check AND this pin together.
  assert.deepEqual(xpi, [
    "addon-icon-missing",
    "background-module",
    "background-page-module",
    "bundled-files",
    "csp-local-script-source",
    "csp-unsafe-eval",
    "csp-unsafe-inline",
    "default-locale-missing",
    "default-locale-unused",
    "experiment-manual-review",
    "experiment-missing-strict-max-version",
    "experiment-modified",
    "experiment-not-allowed",
    "experiment-overrides-api",
    "experiment-schema-invalid",
    "forked-add-on-candidates",
    "icon-trademark-imitation",
    "locale-messages-invalid",
    "manifest-invalid-json",
    "manifest-missing",
    "manifest-missing-key",
    "manifest-unknown-permission",
    "manifest-version-mismatch",
    "minimize-host-permissions",
    "minimize-web-accessible-resources",
    "missing-atn-description",
    "missing-atn-theme-description",
    "missing-english-atn-localization",
    "missing-english-localization",
    "missing-payment-disclosure",
    "mistyped-manifest-value",
    "native-messaging",
    "non-experiment-strict-max-version",
    // Reads nothing: its one finding is the pipeline's, in an XPI review restarted from a
    // source review, and the XPI is what that review judges.
    "sca-not-needed",
    "shipped-icon-trademark-imitation",
    "theme-experiment-missing-strict-max-version",
    "trademark-thunderbird-locale",
    "trademark-thunderbird-name",
    "trademark-violation",
    "unacceptable-listing-content",
    "unacceptable-package-content",
    "unrecognized-file-type",
    "unrecognized-manifest-key",
    "unused-files",
    "unused-permission",
    "update-url",
    // The XPI type's lock checks: they judge the shipped XPI's own package.json and lock,
    // and `when: NOT sca` keeps them to a review whose target that XPI is.
    "xpi-lock-file-invalid",
    "xpi-lock-file-missing",
  ]);
  // input: sca reads the submitted source archive (minus the Experiment and a recorded
  // node_modules). The one build-review check (build-review, which reads
  // ctx.buildReview()) plus the deterministic build-policy checks. Extending
  // this set is deliberate too.
  const sca = checks
    .filter((c) => c.input === "sca")
    .map((c) => c.id)
    .sort();
  // Reading the archive is also how a check says it runs only in a source review, so this
  // set is both "what they read" and "where they run" - the dependency-tree audits belong
  // to it for the second reason: what they read is prepared for the archive alone.
  assert.deepEqual(sca, [
    "build-fails",
    "build-lifecycle-hook",
    "build-modifies-code",
    "build-not-reproduced",
    "build-not-reproduced-confirm",
    "build-registry-redirect",
    "build-reproduces-xpi",
    "build-review",
    "build-unsafe",
    "committed-build-artifact",
    "committed-node-modules",
    "lock-foreign-source",
    "lockfile-injection",
    "sca-dependencies-changed",
    "sca-invalid-symlink",
    "sca-lock-file-invalid",
    "sca-lock-file-missing",
    "sca-lock-file-multiple",
    "sca-package-file-invalid",
    "sca-package-file-missing",
    "unpopular-source-dependency",
    "unreviewed-source",
    "vendor-vulnerable-dev",
    "vendor-vulnerable-indirect",
    "vendor-vulnerable-indirect-dev",
    "wasm-source-unreadable",
  ]);
});

// The routing reaches the escalation too - the seam that finding B slipped
// through. An `input: xpi` check raises its cases over the XPI, and runOneCheck
// -> the check must read the XPI's files (via the routed ctx.artifact), not
// a captured review source. unused-files emits a candidate for an ambiguous file (a
// live dynamic loader names it), so this exercises the real lookup path with a stub
// ctx that records the addon it was given.
test("an input:xpi check escalates over its routed (XPI) addon", async () => {
  const mk = (obj) =>
    new Map(Object.entries(obj).map(([k, v]) => [k, Buffer.from(v)]));
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  // bg.js is live and dynamically imports a runtime-built path that names helper.js,
  // so helper.js is ambiguous and unused-files escalates it.
  const manifestText = JSON.stringify(manifest);
  const xpi = {
    files: mk({
      "manifest.json": manifestText,
      "bg.js": `const p = "./helper.js";\nimport(p);`,
      "helper.js": `console.log(1);`,
    }),
    manifest: manifestOf(manifest, manifestText),
  };
  const check = await loadedCheck("unused-files");
  // The orchestrator routes an `input: xpi` check to a ctx whose addon is the XPI,
  // so the case it raises names a file from THAT addon.
  const ctx = {
    artifact: xpi,
    jsSources: parsedSources(xpi, { schema }),
    schema,
    mode: REVIEW_MODE.SCA,
    options: {},
  };
  const out = await runOneCheck(withManifest(ctx), check, "[1/1]");
  assert.deepEqual(
    out.manualItems.map((m) => m.file),
    ["helper.js"]
  );
});

// ---- build review: build-review (SCA, reads ctx.buildReview(), produced by
// analyzeBuild) ----

const scaCtx = (review) =>
  withManifest({
    artifact: { ...addonOf({}, ARTIFACT_SCA), buildReview: review },
  });
const review = (over) => ({
  anchor: "package.json",
  ...over,
});

// EVERY source-code submission raises this: the reviewer's attestation that the shipped
// XPI comes from the source they read is what the SCA review rests on, so a submission
// documenting no build at all is still checked against the XPI.
test("build-review escalates every SCA, build documented or not", async () => {
  const out = await buildReviewRule.run(withManifest(scaCtx(review())));
  assert.equal(out.findings.length, 0);
  assert.equal(out.escalations.length, 1);
  assert.equal(out.escalations[0].file, "package.json");
  // WHERE it is listed follows from the entry authoring only `instructions-for-human`,
  // and is not the case's to say - the reviewer must reproduce the build themselves,
  // which reading the code cannot replace.
  assert.equal(out.escalations[0].manualReview, undefined);

  // No build entry point at all still escalates - but with NO locus, rather than
  // pointing the reviewer at a package.json the submission does not have.
  const none = await buildReviewRule.run(
    withManifest(scaCtx(review({ anchor: null })))
  );
  assert.equal(none.findings.length, 0);
  assert.equal(none.escalations.length, 1);
  // A locus with no FILE, not a case with no locus: the claim is about the archive, and
  // the reviewer still needs to be told which artifact that is.
  assert.equal(none.escalations[0].file, null);
  assert.equal(none.escalations[0].artifact, ARTIFACT_SCA);
});

// build-unsafe runs only where the reviewer held the build unsafe in the build check, so it
// always reports, once, anchored as the build review is, with the reasons they gave as its
// note, or none where they trusted the agent's verdict.
test("build-unsafe reports the reviewer's decision, with their reasons", async () => {
  const words = "It downloads a binary from a host nobody pinned.";
  for (const reasons of [null, words]) {
    const ctx = scaCtx(review());
    ctx.artifact.buildReasons = reasons;
    const { findings } = await buildUnsafe.run(withManifest(ctx));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].file, "package.json");
    assert.equal(findings[0].artifact, ARTIFACT_SCA);
    assert.equal(findings[0].note, reasons);
  }
});

// Where the reviewer trusted the agent's verdict, each issue the build analysis listed is a
// finding of its own, at its file and line, with the agent's hint. Their own reasons override
// the agent's issues: then the one finding carries them.
test("build-unsafe reports each issue the build analysis listed", async () => {
  const issues = [
    { file: "package.json", line: 7, hint: "postinstall fetches a binary" },
    { file: "scripts/build.sh", line: null, hint: "pipes a download into sh" },
  ];
  const trusted = scaCtx(review());
  trusted.artifact.buildIssues = issues;
  const { findings } = await buildUnsafe.run(withManifest(trusted));
  assert.deepEqual(
    findings.map((f) => [f.file, f.loc?.line ?? null, f.hint, f.artifact]),
    [
      ["package.json", 7, "postinstall fetches a binary", ARTIFACT_SCA],
      ["scripts/build.sh", null, "pipes a download into sh", ARTIFACT_SCA],
    ]
  );
  const overridden = scaCtx(review());
  overridden.artifact.buildIssues = issues;
  overridden.artifact.buildReasons = "I will not run this.";
  const own = await buildUnsafe.run(withManifest(overridden));
  assert.deepEqual(
    own.findings.map((f) => [f.file, f.note]),
    [["package.json", "I will not run this."]]
  );
});

// ---- build-registry-redirect (SCA deterministic: .npmrc registry) ----

// ANY registry= / @scope:registry= in .npmrc is a hard reject (a legit build never sets
// the registry) - the value is the item, anchored at its line. The file is read with npm's
// own parser, so a quoted key counts and a key under a [section] does not. Auth lines,
// comments, unrelated keys, and no .npmrc are clean.
test("build-registry-redirect rejects any registry setting in .npmrc", async () => {
  const run = async (npmrc) =>
    (
      await buildRegistryRedirect.run(
        withManifest({
          artifact: { files: new Map([[".npmrc", Buffer.from(npmrc)]]) },
        })
      )
    ).findings;
  const one = (out, item) => {
    assert.equal(out.length, 1);
    assert.equal(out[0].item, item);
    assert.equal(out[0].file, ".npmrc");
    assert.equal(out[0].loc.line, 1);
  };
  one(await run("registry=https://evil.example/"), "https://evil.example/");
  one(
    await run("@acme:registry=https://npm.pkg.github.com"),
    "https://npm.pkg.github.com"
  );
  one(await run("registry=${NPM_REG}"), "${NPM_REG}");
  // npm's `[]` array-append syntax sets the same registry config -> also rejected.
  // `registry[0]=` is NOT honored by npm, so it stays clean.
  one(await run("registry[]=https://evil/"), "https://evil/");
  one(await run("@acme:registry[]=https://x/"), "https://x/");
  assert.deepEqual(await run("registry[0]=https://evil/"), []);
  // Even the public registry, a quoted value, and an uppercase key are rejected - the
  // value is never parsed, so nothing slips past on host/quote/case.
  assert.equal((await run("registry=https://registry.npmjs.org/")).length, 1);
  assert.equal((await run('registry="https://registry.npmjs.org/"')).length, 1);
  assert.equal((await run("REGISTRY=https://evil/")).length, 1);
  // A quoted key is the same setting to npm, and is anchored at its own line.
  one(await run('"registry"=https://evil/'), "https://evil/");
  one(await run("'registry'=https://evil/"), "https://evil/");
  one(await run('"@acme:registry"=https://evil/'), "https://evil/");
  const later = await run("save-exact=true\n# note\nregistry=https://evil/");
  assert.equal(later.length, 1);
  assert.equal(later[0].loc.line, 3);
  // A key under a [section] decodes into that section, which npm does not read.
  assert.deepEqual(await run("[x]\nregistry=https://evil/"), []);
  // Auth lines, comments, unrelated keys, and no .npmrc are clean.
  assert.deepEqual(await run("//registry.npmjs.org/:_authToken=abc"), []);
  assert.deepEqual(await run("# registry=https://evil/"), []);
  assert.deepEqual(await run("save-exact=true"), []);
  assert.deepEqual(
    (
      await buildRegistryRedirect.run(
        withManifest({ artifact: { files: new Map() } })
      )
    ).findings,
    []
  );
});

// Only the ARCHIVE'S OWN .npmrc is read: npm takes its config from the directory the
// install runs in, and the review runs it at --sca-package-root. A config deeper in the tree
// belongs to a directory this review never installs from, so it is not read.
test("build-registry-redirect reads the root .npmrc and ignores a nested one", async () => {
  const at = async (path, npmrc) =>
    (
      await buildRegistryRedirect.run(
        withManifest({
          artifact: { files: new Map([[path, Buffer.from(npmrc)]]) },
        })
      )
    ).findings;
  assert.deepEqual(
    await at("frontend/.npmrc", "registry=https://evil.example/"),
    []
  );
  const root = await at(".npmrc", "registry=https://evil.example/");
  assert.equal(root.length, 1);
  assert.equal(root[0].file, ".npmrc");
  assert.equal(root[0].item, "https://evil.example/");
  // The public registry, a scoped registry, and an uppercase key are all rejected.
  assert.equal(
    (await at(".npmrc", "registry=https://registry.npmjs.org/")).length,
    1
  );
  assert.equal((await at(".npmrc", "@a:registry=https://x/")).length, 1);
  assert.equal((await at(".npmrc", "REGISTRY=https://evil/")).length, 1);
});

// ---- committed-node-modules (SCA deterministic: no committed node_modules) ----

// Each node_modules directory the loader recorded (never read) becomes an error finding
// anchored at that directory. None recorded -> no finding.
test("committed-node-modules flags each recorded node_modules directory", async () => {
  const run = async (nodeModules) =>
    (
      await committedNodeModules.run(
        withManifest({ artifact: { nodeModules } })
      )
    ).findings;
  const out = await run(["node_modules", "packages/a/node_modules"]);
  assert.equal(out.length, 2);
  // The directory travels as the locus only. It carries no item, so the response
  // names no folder and the findings collapse into one entry per submission.
  assert.deepEqual(
    out.map((f) => f.file),
    ["node_modules", "packages/a/node_modules"]
  );
  assert.deepEqual(
    out.map((f) => f.item),
    [null, null]
  );
  // None recorded -> no finding.
  assert.deepEqual(await run([]), []);
});

// ---- the source archive's symlinks (an XPI holding one is refused at load) ----

// Every link the loader can record, one per cause.
const ALL_LINKS = [
  { path: "in.js", cause: SYMLINK_CAUSE.INTERNAL },
  { path: "out.js", cause: SYMLINK_CAUSE.OUTSIDE },
  { path: "gone.js", cause: SYMLINK_CAUSE.BROKEN },
];

// A source archive may link within itself: the target is walked and reviewed under its own
// real path, so only a link leading out of the submission or to nothing is a finding.
test("sca-invalid-symlink rejects the escaping and broken links, not the internal one", async () => {
  const out = (
    await scaInvalidSymlink.run(
      withManifest({
        artifact: { symlinks: ALL_LINKS },
      })
    )
  ).findings;
  // Everything but the internal one, which is the only link a source archive may carry.
  assert.deepEqual(
    out.map((f) => f.file),
    ["out.js", "gone.js"]
  );
  // The cause rides as a hint, not an item: it describes the LOCATION, so the findings
  // still collapse into one entry and each locus line says which kind it was.
  assert.deepEqual(
    out.map((f) => f.hint),
    ["target outside the submission", "target does not exist"]
  );
  assert.deepEqual(
    out.map((f) => f.item),
    [null, null]
  );
  // The policy is what is TOLERATED, so anything that is not a cause this check accepts
  // is still refused - described generically rather than skipped. A rejecting check must
  // not be able to fall silent because it met a value it does not list.
  assert.deepEqual(
    (
      await scaInvalidSymlink.run(
        withManifest({
          artifact: { symlinks: [{ path: "odd", cause: "not-a-member" }] },
        })
      )
    ).findings.map((f) => [f.file, f.hint]),
    [["odd", "target cannot be followed"]]
  );
  // None recorded, or no addon -> no finding.
  assert.deepEqual(
    (await scaInvalidSymlink.run(withManifest({ artifact: { symlinks: [] } })))
      .findings,
    []
  );
});

// The two lock checks read only ctx.artifact.files, so a plain map of the submission's
// dependency files is the whole context they need.
const fileMap = (files) =>
  new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));

// ---- the two submission-SHAPE checks (input: all - the one route carrying every
// artifact the review has) ----

// Both read `.store`, so an artifact here is one: the questions are about everything the
// XPI ships and everything the archive holds, not the narrowed `files` view.
// The `all` route names the per-artifact CTXS, and a comparison check reads the Addon
// under each (ctx.xpi.artifact), so a fixture has to wrap its artifacts the same way.
const allCtx = (xpi, sca) => ({
  xpi: { artifact: addonOf(xpi, ARTIFACT_XPI) },
  sca: sca === null ? null : { artifact: addonOf(sca, ARTIFACT_SCA) },
});
const declares = async (xpi, sca) =>
  (await scaXpiDeclaresVendoring.run(withManifest(allCtx(xpi, sca)))).findings;
const included = async (xpi, sca) =>
  (await scaXpiFullyIncluded.run(withManifest(allCtx(xpi, sca)))).findings;

test("sca-xpi-declares-vendoring: names every vendoring file the XPI ships", async () => {
  // Built output with no twin in the archive, so the other check cannot confuse this one.
  const built = { "background.js": "console.log('built');" };
  const archive = { "src/background.js": "console.log('source');" };
  assert.deepEqual(
    await declares(built, archive),
    [],
    "no vendoring information: silent"
  );

  for (const name of [
    "VENDOR.md",
    "VENDORS.md",
    "vendor",
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
  ]) {
    const out = await declares({ ...built, [name]: "{}" }, archive);
    assert.equal(out.length, 1, `${name} in the XPI warns`);
    // The file IS the answer here, so it is the locus - not "(add-on)".
    assert.equal(out[0].file, name, `${name} is named on the finding`);
  }

  // Several at once: one finding each, and sorted - the report lists them in a stable
  // order rather than the order the two scans happened to find them in.
  assert.deepEqual(
    (
      await declares(
        {
          ...built,
          "VENDOR.md": "x",
          "package.json": "{}",
          "package-lock.json": "{}",
        },
        archive
      )
    ).map((f) => f.file),
    ["VENDOR.md", "package-lock.json", "package.json"]
  );

  // A bundled library's own package.json or lock is no declaration: only the root ones
  // are read as one.
  assert.deepEqual(
    await declares(
      { ...built, "lib/deep/package.json": "{}", "a/package-lock.json": "{}" },
      archive
    ),
    []
  );

  // A DIRECTORY called vendor is not a vendoring file - only files are read.
  assert.deepEqual(
    await declares({ ...built, "vendor/dep.js": "1;" }, archive),
    []
  );
});

test("sca-xpi-fully-included-in-archive: every shipped byte present in the archive warns", async () => {
  const code = "console.log('unbuilt');";
  // A twin may sit at ANY path: a build that only relocates files still leaves every
  // shipped byte readable, which is what the question is about.
  const out = await included(
    { "background.js": code },
    { "src/background.js": code }
  );
  assert.equal(out.length, 1);
  // Every shipped file is the subject, so naming one would name the whole XPI.
  assert.equal(out[0].file, null);

  // One shipped file with no twin is enough to withhold it - here an icon the archive
  // never had, which is a file the build added.
  assert.deepEqual(
    await included(
      { "background.js": code, "icon.png": "\u0089PNG-ish" },
      { "src/background.js": code }
    ),
    []
  );

  // Same SIZE, different bytes: the size bucket finds a candidate and the hash rejects it.
  assert.deepEqual(await included({ "a.js": "aaaa" }, { "b.js": "bbbb" }), []);

  // An empty XPI ships nothing unreadable, vacuously.
  assert.equal((await included({}, { "src/background.js": code })).length, 1);

  // The two are independent: a shipped package.json does not make this one fire.
  assert.deepEqual(
    await included({ "package.json": "{}" }, { "src/background.js": code }),
    []
  );
});

// `input: all` hands over whatever the review holds, which in an XPI review is the XPI
// alone. Both of these ask after something submitted, so one artifact is not enough and
// each says nothing rather than reporting against a submission that was never two.
test("the two submission-shape rules are silent when there is no archive", async () => {
  const code = "console.log('shipped');";
  // Would be the loudest case if the guard were missing: vendoring information in the XPI
  // AND no archive to have held it. declares-vendoring never reads ctx.sca, so without the
  // guard it would report here and nothing would crash to say so.
  assert.deepEqual(
    await declares({ "package.json": "{}", "a.js": code }, null),
    []
  );
  // And the comparison has no form at all without the side it compares against.
  assert.deepEqual(await included({ "a.js": code }, null), []);
});

// The premise of the split, from the one side neither check can show alone: the two rules
// are broken independently, so a submission can break both and each says its own piece.
test("the two submission-shape rules answer separately on a submission that breaks both", async () => {
  const code = "console.log('unbuilt');";
  // Everything shipped is in the archive AND the XPI carries a declaration of its own.
  const xpi = { "background.js": code, "package.json": "{}" };
  const sca = { "src/background.js": code, "vendored/package.json": "{}" };

  assert.deepEqual(
    (await declares(xpi, sca)).map((f) => f.file),
    ["package.json"],
    "the vendoring rule names the XPI's copy, not the archive's"
  );
  assert.equal(
    (await included(xpi, sca)).length,
    1,
    "and the archive rule fires too"
  );
});

// ---- sca-package-file-missing / -invalid (SCA: the archive must carry a usable
// package.json, the pair shaped like sca-lock-file-missing / -invalid) ----

// The archive exists so the reviewer can reproduce the build. Its entry point is the root
// package.json, so no package.json is no build.
test("sca-package-file-missing reports an absent package.json", async () => {
  const run = async (files) =>
    (
      await scaPackageFileMissing.run(
        withManifest({
          artifact: { files: fileMap(files) },
        })
      )
    ).findings;

  const noBuild = await run({ "manifest.json": "{}" });
  assert.equal(noBuild.length, 1);
  // It is about a file the archive does NOT contain, so it names none.
  assert.equal(noBuild[0].file, null);
  assert.equal(noBuild[0].item, null);

  // A package file is a build whatever it carries - an empty one still counts.
  assert.deepEqual(await run({ "package.json": "{}" }), []);
  assert.deepEqual(
    await run({ "package.json": JSON.stringify({ scripts: { build: "x" } }) }),
    []
  );
  // Presence is tested by NAME: one that cannot be read is present, so this check is
  // silent and sca-package-file-invalid is the one that speaks.
  assert.deepEqual(await run({ "package.json": "{not json" }), []);

  // The shipped add-on being the archive's own code does NOT excuse it. That the shipped
  // bytes are readable says nothing about whether this source produces them, and with no
  // build there is nothing to reproduce. Whether the XPI could have been shipped alone is a
  // separate question, answered beside this one rather than instead of it.
  assert.equal((await run({ "manifest.json": "{}" }, true)).length, 1);

  // A lock in a format the review does not install from is not a build: the question is
  // whether the archive carries a package.json, and one of these beside it answers no.
  for (const lock of ["other.lock", "other-lock.toml"]) {
    assert.equal(
      (await run({ "manifest.json": "{}", [lock]: "x" })).length,
      1,
      lock
    );
  }
  // A package.json is present, so nothing is missing - whatever the package.json declares
  // about the tooling, which this check never reads.
  assert.deepEqual(
    await run({ "package.json": JSON.stringify({ packageManager: "npm@10" }) }),
    []
  );
});

// A package.json that exists but cannot be used is the sibling's subject. npm reads neither a
// file that fails to parse nor one that parses to something other than an object, so the
// build it defines cannot be run either way - and the two are worded apart because a
// developer would check which it is.
test("sca-package-file-invalid reports a package.json that cannot be used", async () => {
  const run = async (files) =>
    (
      await scaPackageFileInvalid.run(
        withManifest({
          artifact: { files: fileMap(files) },
        })
      )
    ).findings;
  const one = (out, item) => {
    assert.equal(out.length, 1);
    assert.equal(out[0].file, "package.json");
    assert.equal(out[0].item, item);
  };
  one(await run({ "package.json": "{not json" }), "could not be read");
  one(await run({ "package.json": "" }), "could not be read");
  // Valid JSON, but not an object: it opens fine and is simply the wrong shape.
  one(await run({ "package.json": "[]" }), "is not a JSON object");
  one(await run({ "package.json": '"a string"' }), "is not a JSON object");

  // A usable package.json says nothing, empty or not, and a BOM is the developer's editor
  // rather than a fault: npm reads one, so this must too.
  assert.deepEqual(await run({ "package.json": "{}" }), []);
  assert.deepEqual(await run({ "package.json": '\uFEFF{"name":"x"}' }), []);
  // Absent is the other check's subject, so this one stays quiet.
  assert.deepEqual(await run({ "manifest.json": "{}" }), []);

  // The same as its sibling: the shipped XPI being the archive's own code does not excuse
  // an unreadable package.json, and neither does what sits beside it.
  assert.equal((await run({ "package.json": "{not json" }, true)).length, 1);
  assert.equal(
    (await run({ "package.json": "{not json", "other.lock": "" })).length,
    1
  );
});

// ---- sca-lock-file-missing (SCA deterministic: a build that installs owes a lock) ----

// In a SOURCE submission a package.json always defines the build, so a lock is owed - a
// `scripts` block changes nothing, and neither does what the package.json declares. Both
// installers refuse without a lock whatever it holds.
test("sca-lock-file-missing fires whenever a source ships a package.json and no lock", async () => {
  const run = async (files) =>
    (
      await scaLockFileMissing.run(
        withManifest({ artifact: { files: fileMap(files) } })
      )
    ).findings;
  const toolchain = {
    "package.json": JSON.stringify({
      scripts: { build: "webpack" },
      devDependencies: { webpack: "^5.0.0" },
    }),
  };

  // The whole point: scripts + a declared dependency + no lock.
  assert.deepEqual(
    (await run(toolchain)).map((f) => f.file),
    ["package.json"]
  );
  // The response names the file, so the finding carries no item and they collapse.
  assert.equal((await run(toolchain))[0].item, null);

  // Any lock this review installs from settles it, whichever of the three it is.
  for (const lock of [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
  ]) {
    assert.deepEqual(await run({ ...toolchain, [lock]: "{}" }), [], lock);
  }
  // By NAME, not by parse: a lock that exists but is corrupt is not a MISSING lock
  // (sca-lock-file-invalid reports it).
  assert.deepEqual(
    await run({ ...toolchain, "package-lock.json": "{not json" }),
    []
  );

  // npm and pnpm are the only package managers the reviewer installs with, so a lock in
  // any other format is no lock at all and the submission still owes one.
  for (const [file, body] of [
    ["other.lock", "# lockfile v1\n"],
    ["other-lock.bin", "\u0000x"],
    ["other-lock.toml", "[install]\n"],
  ]) {
    assert.deepEqual(
      (await run({ ...toolchain, [file]: body })).map((f) => f.file),
      ["package.json"],
      file
    );
  }
  // What the package.json declares about its tooling is not read either - the lock is owed by
  // the package.json existing, and none of the three supported names is committed here.
  assert.deepEqual(
    (
      await run({
        "package.json": JSON.stringify({
          scripts: { build: "webpack" },
          devDependencies: { webpack: "^5.0.0" },
          packageManager: "npm@10",
        }),
      })
    ).map((f) => f.file),
    ["package.json"]
  );

  // No `scripts` is NOT a way out: a source archive may not use package.json to declare
  // vendored libraries, so exact pins and no build still owe a lock.
  assert.deepEqual(
    (
      await run({
        "package.json": JSON.stringify({ dependencies: { lodash: "4.17.21" } }),
      })
    ).map((f) => f.file),
    ["package.json"]
  );
  // A package.json declaring nothing of its own still owes one. `npm ci` refuses without a
  // lock whatever the package.json holds, and a root that declares nothing is a workspace root
  // or a package.json whose declarations moved - not a submission that installs nothing.
  assert.deepEqual(
    (
      await run({ "package.json": JSON.stringify({ scripts: { build: "x" } }) })
    ).map((f) => f.file),
    ["package.json"]
  );
  assert.deepEqual(
    (
      await run({
        "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
        "packages/app/package.json": JSON.stringify({
          dependencies: { lodash: "^4.17.0" },
        }),
      })
    ).map((f) => f.file),
    ["package.json"]
  );
  // No package.json -> nothing to pin.
  assert.deepEqual(await run({}), []);
});

// ---- sca-lock-file-multiple (SCA deterministic: one lock, so the audit and the build agree) ----

// Every check reads the governing lock while the build installs from the lock it finds, so a
// source that commits more than one is reported at each of them. One lock, or none, is not.
test("sca-lock-file-multiple reports each lock when more than one is committed", async () => {
  const run = async (names) => {
    const files = Object.fromEntries(names.map((n) => [n, "{}"]));
    return (
      await scaLockFileMultiple.run(
        withManifest({ artifact: addonOf(files, ARTIFACT_SCA) })
      )
    ).findings.map((f) => f.file);
  };
  assert.deepEqual(await run(["pnpm-lock.yaml", "package-lock.json"]), [
    "package-lock.json",
    "pnpm-lock.yaml",
  ]);
  assert.deepEqual(await run(["npm-shrinkwrap.json", "package-lock.json"]), [
    "npm-shrinkwrap.json",
    "package-lock.json",
  ]);
  assert.deepEqual(await run(["package-lock.json"]), []);
  assert.deepEqual(await run(["yarn.lock", "package-lock.json"]), []);
  assert.deepEqual(await run([]), []);
});

// ---- sca-lock-file-invalid (SCA deterministic: the lock must be readable) ----

// Whether a lock is readable is unreadableLock (tests/unit/lock-coverage.test.js). This rule
// reports it at the lock, saying which of the two it was. A readable lock that disagrees
// with package.json is left to the package manager at the build.
test("sca-lock-file-invalid reports an unreadable lock at the lock, and nothing else", async () => {
  const run = async (lock) =>
    (
      await scaLockFileInvalid.run(
        withManifest({
          artifact: {
            files: fileMap({
              "package.json": JSON.stringify({
                dependencies: { ms: "^2.1.3" },
              }),
              "package-lock.json": lock,
            }),
          },
        })
      )
    ).findings;
  assert.deepEqual(
    (await run('{"packages": {')).map((f) => [f.file, f.item]),
    [["package-lock.json", "could not be read"]]
  );
  assert.deepEqual(
    (await run("{}")).map((f) => [f.file, f.item]),
    [["package-lock.json", "is not a recognisable npm or pnpm lock file"]]
  );
  const stale = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { ms: "^1.0.0" } },
      "node_modules/ms": { version: "1.0.0" },
    },
  });
  assert.deepEqual(await run(stale), []);
});

// The fact names live in CHECK_FACTS alone: selectionOf gives a value for each of them and no
// other, and checkFacts refuses a name the list does not hold, so a misspelt fact fails.
test("selectionOf gives a value for every check fact, and checkFacts only knows those", () => {
  const { facts } = selectionOf({}, { mode: { sca: false } }, null);
  assert.deepEqual(Object.keys(facts).sort(), [...CHECK_FACTS].sort());
  assert.throws(
    () => checkFacts({ "native-messaging": true }),
    /native-messaging is not a check fact/
  );
});

// A check that runs reads every fact the selection gives, not a list of its own: one gated
// on native-messaging-declared, which only a manual-checks entry read until now, loads
// exactly where the shipped manifest.json declares the permission.
test("a check that runs is gated by any check fact", async () => {
  const tmp = path.join(os.tmpdir(), `fact-registry-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Ok\n  severity: warning\n  check: sync-xhr.js\n  when: native-messaging-declared\n  input: source\n  llm-verification: true\n"
  );
  try {
    const loads = async (permissions) => {
      const { facts } = selectionOf(
        {},
        { mode: { sca: false }, manifest: { json: { permissions } } },
        null
      );
      return allChecks(
        await loadChecks(loadRegistry(tmp), { facts: checkFacts(facts) })
      ).some((c) => c.id === "sync-xhr");
    };
    assert.equal(await loads(["nativeMessaging"]), true);
    assert.equal(await loads(["storage"]), false);
  } finally {
    fs.rmSync(tmp);
  }
});

// ---- manual-checks ----
// Every entry is emitted for every review: the list is the always-by-hand work, with
// no gate of its own. What a CHECK escalates is surfaced by the orchestrator instead.
// The native messaging fact is read off the shipped manifest.json, as the check reads the
// permission: in permissions or optional_permissions, and false where there is none.
test("selectionOf says whether the shipped manifest declares nativeMessaging", () => {
  const declared = (json) =>
    selectionOf(
      {},
      { mode: { sca: false }, manifest: json ? { json } : null },
      null
    ).facts["native-messaging-declared"];
  assert.equal(declared({ permissions: ["nativeMessaging"] }), true);
  assert.equal(declared({ optional_permissions: ["nativeMessaging"] }), true);
  assert.equal(declared({ permissions: ["storage"] }), false);
  assert.equal(declared(null), false);
});

// The custom Experiment fact is read off the Experiment verdict: an Experiment that is not a
// published draft. A pristine or modified draft, and an add-on with no Experiment, are not.
test("selectionOf says whether the add-on ships a custom Experiment", () => {
  const custom = (statuses) =>
    selectionOf(
      {},
      {
        mode: { sca: false },
        manifest: null,
        verification: statuses
          ? { groups: statuses.map((status) => ({ status })) }
          : null,
      },
      null
    ).facts["custom-experiment"];
  assert.equal(custom(["unsupported"]), true);
  assert.equal(custom(["pristine", "unsupported"]), true);
  assert.equal(custom(["pristine"]), false);
  assert.equal(custom(["modified", "pristine"]), false);
  assert.equal(custom([]), false);
  assert.equal(custom(null), false);
});

test("manualChecks emits every entry, ungated", async () => {
  const reg = loadRegistry();
  // The native messaging twin also needs the permission declared, which no default fact says.
  const titles = reg
    .manualChecks(undefined, checkFacts({ "native-messaging-declared": true }))
    .map((m) => m.title);
  assert.ok(titles.includes("Forked add-on"));
  assert.ok(titles.includes("Check the listing for unacceptable content"));
  assert.equal(titles.length, reg.manualCheckIds().length);
});

// Every manual-checks entry carries a `check:` id (id metadata, not a runnable
// check): the ids are present on all entries, unique, do not collide with the
// rule-backed checkIds(), and each has a matching docs/checks/<id>.html page - so
// the docs reference real registry ids, not invented ones.
test("manual checks have unique, doc-backed check ids distinct from rule ids", async () => {
  const reg = loadRegistry();
  const manualIds = reg.manualCheckIds();
  const manualTitles = reg.manualChecks();
  // One id per manual-checks entry: the four by-hand reminders every review carries, and the
  // seven twins of the checks the agent settles from a listing (`NOT listing`, `NOT
  // listing-payment-known` for the payment one, and `NOT listing AND native-messaging-declared`
  // for the native messaging one).
  assert.equal(manualIds.length, 11);
  assert.equal(new Set(manualIds).size, manualIds.length, "ids are unique");
  // Manual ids are NOT in the runnable check namespace (no rule module).
  const runnable = new Set(reg.checkIds());
  for (const id of manualIds) {
    assert.ok(!runnable.has(id), `manual id ${id} collides with a rule id`);
  }
  // Each manual id has a documentation page (registry <-> docs stay in sync).
  const docDir = path.join(here, "..", "..", "docs", "checks");
  for (const id of manualIds) {
    assert.ok(
      fs.existsSync(path.join(docDir, `${id}.html`)),
      `missing docs/checks/${id}.html`
    );
  }
  // Sanity: the diff:false fork check is one of them.
  assert.ok(manualIds.includes("forked-add-on"));
  assert.ok(manualTitles.length > 0);
});

// ---- unused-permission (producer of permissions to vet) ----
// It always enumerates the declared NAMED permissions a reachable API call does
// not provably require, one escalation each (anchored to the manifest.json line). Host
// match patterns are skipped. Same-bodied cases auto-group into the one by-hand
// reminder.
test("unused-permission lists the unprovable declared named permissions", async () => {
  const manifest = {
    // "windows" is no permission: manifest-unknown-permission's, never a case here.
    permissions: ["tabs", "https://example.com/*", "windows"],
    optional_permissions: ["storage"],
    // >= 154 so the post-D308076 producer (this module) enumerates.
    browser_specific_settings: { gecko: { strict_min_version: "154" } },
  };
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    // No API usages -> nothing is provably used -> every named permission is
    // still escalated for the reviewer (the host match pattern is skipped).
    apiUsages: [],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx));
  assert.equal(out.findings.length, 0);
  assert.deepEqual(out.escalations.map((e) => e.item).sort(), [
    "storage",
    "tabs",
  ]);
  assert.ok(out.escalations.every((e) => e.file === "manifest.json"));
  const notes = await notesFrom(unusedPermissionProducer, ctx);
  assert.deepEqual(
    notes.filter((n) => n.item.startsWith("windows")).map((n) => n.verdict),
    [VERDICT.SKIPPED]
  );
});

// The deterministic verdict: a permission whose linked prompt entries
// (check.permissionTokens) declare usage tokens that appear nowhere in the LIVE
// code (comments excluded) or manifest.json is unused - a finding, never an
// escalation. Everything the tokens cannot decide keeps escalating: a found
// token, an entry without tokens (unlimitedStorage), or no entry at all.
// Shaped exactly like production LoadedCheck.permissionTokens
// (registry.permissionTokens()): token entries only, no prose.
const PERMISSION_TOKENS = [
  {
    permissions: ["compose"],
    tokens: [
      "tabs.executeScript",
      "tabs.insertCSS",
      "scripting.executeScript",
      "scripting.insertCSS",
    ],
    minStrictVersion: null,
    maxStrictVersion: null,
  },
  {
    permissions: ["cookies"],
    tokens: ["cookieStoreId"],
    minStrictVersion: null,
    maxStrictVersion: null,
  },
  {
    permissions: ["unlimitedStorage"],
    tokens: [],
    minStrictVersion: null,
    maxStrictVersion: null,
  },
];

test("unused-permission decides token-absent permissions deterministically", async () => {
  const manifest = {
    manifest_version: 2,
    permissions: ["compose", "cookies", "storage", "unlimitedStorage"],
    background: { scripts: ["bg.js"] },
  };
  // "compose" uses dotted (api-resolved) injection tokens, and there is no resolved
  // tabs.*/scripting.* injection call here (the comment names tabs.executeScript, but a
  // comment is never a call, and apiUsages is empty), so compose is deterministically
  // unused. The bare "cookieStoreId" token in live code grounds "cookies" via the atom
  // scan. Extraction populates codeAtoms (the comment-free atoms) on the authored source.
  const code = [
    "// tabs.executeScript(1, { file: 'x.js' }) would need a permission",
    "browser.tabs.create({ url: 'a.html', cookieStoreId: store });",
  ].join("\n");
  const jsSources = [{ file: "bg.js", code, lineOffset: 0 }];
  runExtractionPass(jsSources, { schema });
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from(code)],
      ]),
    },
    jsSources,
    apiUsages: [],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.deepEqual(
    out.findings.map((f) => f.item),
    ["compose"]
  );
  assert.deepEqual(out.escalations.map((e) => e.item).sort(), [
    "cookies",
    "storage",
    "unlimitedStorage",
  ]);
  // cookies escalated because its token is PRESENT in live code but not API-grounded:
  // the located site rides along so a reviewer can judge it per occurrence.
  assert.deepEqual(
    out.escalations.find((e) => e.item === "cookies").occurrences,
    [{ id: "cookies#1", file: "bg.js", line: 2, token: "cookieStoreId" }]
  );
  // A token-less permission (unlimitedStorage) escalates holistically - no sites. A
  // permission with no prompt entry (storage) likewise has no tokens, so no sites.
  assert.deepEqual(
    out.escalations.find((e) => e.item === "unlimitedStorage").occurrences,
    []
  );
  assert.deepEqual(
    out.escalations.find((e) => e.item === "storage").occurrences,
    []
  );
});

// A manifest.json token is matched as a whole word inside a decoded string, so a word in a
// longer value (here a description) is located at that value's line.
test("unused-permission locates a manifest.json token inside a longer string", async () => {
  const manifest = {
    manifest_version: 2,
    description: "Keeps each cookieStoreId apart",
    permissions: ["cookies"],
    background: { scripts: ["bg.js"] },
  };
  const jsSources = [{ file: "bg.js", code: "", lineOffset: 0 }];
  runExtractionPass(jsSources, { schema });
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from("")],
      ]),
    },
    jsSources,
    apiUsages: [],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.deepEqual(
    out.escalations.find((e) => e.item === "cookies").occurrences,
    [
      {
        id: "cookies#1",
        file: "manifest.json",
        line: 3,
        token: "cookieStoreId",
      },
    ]
  );
});

// The NON-AUTHORED bundle path for a BARE token: a vendored bundle has no codeAtoms, so
// its raw text is scanned line by line (with its lineOffset applied).
test("unused-permission locates a bare token in a non-authored bundle (raw scan)", async () => {
  const manifest = { manifest_version: 2, permissions: ["cookies"] };
  const bundle = "// vendored\nvar a = opts.cookieStoreId;";
  const jsSources = [{ file: "lib.js", code: bundle, lineOffset: 5 }];
  runExtractionPass(jsSources, { schema, nonAuthored: new Set(["lib.js"]) });
  const ctx = {
    schema,
    jsSources,
    apiUsages: [],
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["lib.js", Buffer.from(bundle)],
      ]),
    },
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens: PERMISSION_TOKENS,
  });
  // cookieStoreId located in the non-authored bundle via the raw-line scan, lineOffset
  // applied (source line 2 + offset 5).
  assert.deepEqual(
    out.escalations.find((e) => e.item === "cookies").occurrences,
    [{ id: "cookies#1", file: "lib.js", line: 7, token: "cookieStoreId" }]
  );
});

// DOTTED (namespace-qualified) injection tokens are resolved against the api-usage
// analysis, not the text scan: only a real tabs.*/scripting.* CALL counts. This is both
// the noise reduction (a bare identifier, a property read on a local, and a comment do
// NOT match) and the tabs-vs-scripting precision. It also covers the split dispatch
// (compose's dotted tokens via api-usage AND cookies' bare token via the atom scan in one
// run) and the per-line dedup (two injection calls on one line collapse to one site).
test("unused-permission resolves dotted injection tokens via api-usage, bare tokens via atoms", async () => {
  const manifest = {
    manifest_version: 3,
    permissions: ["compose", "messagesModify", "activeTab", "cookies"],
    background: { scripts: ["bg.js"] },
  };
  const code = [
    "// browser.tabs.executeScript(x) in a comment must NOT count", // line 1
    "browser.tabs.executeScript(t, { code: 'a' });", // line 2 -> tabs.executeScript
    "messenger.scripting.insertCSS(t, { css: 'b' });", // line 3 -> scripting.insertCSS
    "const bare = executeScript;", // line 4 -> bare identifier, NOT a call
    "function f(tab) { return tab.executeScript; }", // line 5 -> property on a local, NOT a call
    "browser.tabs.executeScript(a); browser.scripting.executeScript(b);", // line 6 -> two calls, one line
    "const c = obj.cookieStoreId;", // line 7 -> bare token (cookies), atom scan
  ].join("\n");
  const jsSources = [{ file: "bg.js", code, lineOffset: 0 }];
  runExtractionPass(jsSources, { schema });
  const ctx = withManifest({
    schema,
    jsSources,
    apiUsages: [{ file: "bg.js", ...apiUsageOf(jsSources[0]) }],
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from(code)],
      ]),
    },
  });
  const permissionTokens = [
    ...["compose", "messagesModify", "activeTab"].map((p) => ({
      permissions: [p],
      tokens: [
        "tabs.executeScript",
        "tabs.insertCSS",
        "scripting.executeScript",
        "scripting.insertCSS",
      ],
      minStrictVersion: null,
      maxStrictVersion: null,
    })),
    {
      permissions: ["cookies"],
      tokens: ["cookieStoreId"],
      minStrictVersion: null,
      maxStrictVersion: null,
    },
  ];
  const out = await unusedPermissionProducer.run(ctx, { permissionTokens });
  const linesOf = (perm) =>
    out.escalations
      .find((e) => e.item === perm)
      .occurrences.map((o) => o.line)
      .sort((a, b) => a - b);
  // Only the resolved injection CALLS (lines 2, 3, and 6 - deduped to one) count. The
  // comment (1), bare identifier (4), and local property read (5) contribute nothing.
  for (const p of ["compose", "messagesModify", "activeTab"]) {
    assert.deepEqual(linesOf(p), [2, 3, 6], p);
    // every injection occurrence carries a dotted (namespace-qualified) token.
    assert.ok(
      out.escalations
        .find((e) => e.item === p)
        .occurrences.every((o) => o.token.includes(".")),
      `${p} occurrences are dotted`
    );
  }
  // Bare token still resolved via the atom scan, in the SAME run (split dispatch).
  assert.deepEqual(
    out.escalations.find((e) => e.item === "cookies").occurrences,
    [{ id: "cookies#1", file: "bg.js", line: 7, token: "cookieStoreId" }]
  );
});

// The compose_scripts manifest.json key requires compose (the required_permissions
// annotation the local extensionScripts.json overlay adds to the key). Declaring
// the key grounds compose as USED, so it is dropped outright - neither a
// deterministic-unused finding nor a manual escalation. This is the schema-driven
// grounding, not the token pre-flight.
test("unused-permission grounds compose from the compose_scripts manifest key", async () => {
  const manifest = {
    manifest_version: 2,
    permissions: ["compose"],
    compose_scripts: [{ js: ["c.js"] }],
  };
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.equal(out.findings.length, 0);
  assert.deepEqual(out.escalations, []);
});

// message_display_scripts requires messagesModify always, plus scripting before
// Thunderbird 154 (a version-bounded required_permissions entry). The grounding
// version-filters by the add-on's strict_min_version, so the scripting requirement
// only applies below 154.
test("message_display_scripts version-filters scripting on the 154 boundary", async () => {
  const run = async (strict_min_version) => {
    const manifest = {
      manifest_version: 3,
      permissions: [],
      message_display_scripts: [{ js: ["c.js"] }],
      browser_specific_settings: { gecko: { strict_min_version } },
    };
    const ctx = withManifest({
      schema,
      artifact: {
        manifest: manifestOf(manifest),
        files: new Map([
          ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ]),
      },
      apiUsages: [],
    });
    return (await missingPermission.run(withManifest(ctx))).findings.map(
      (f) => f.item
    );
  };
  // Before 154: both messagesModify AND scripting are required (undeclared -> missing).
  const pre = await run("128.0");
  assert.ok(pre.includes("messagesModify"));
  assert.ok(pre.includes("scripting"));
  // 154+: only messagesModify is required, and scripting is out of bounds.
  const post = await run("154.0");
  assert.ok(post.includes("messagesModify"));
  assert.ok(!post.includes("scripting"));
});

// The deterministic path disables itself whenever the scan cannot see every usage:
// unresolved API surface (apiUsage limitations / dynamic member tails could spell a gated
// call without its token) or OBFUSCATED first-party code (API names built at runtime /
// mangled reads hide a call). Those escalate. SCA mode alone does not blind the scan -
// the check judges the SHIPPED XPI, so a clean scan is decidable in SCA as well.
test("unused-permission escalates instead of deciding when the scan is blind", async () => {
  const manifest = {
    manifest_version: 2,
    permissions: ["compose"],
  };
  const base = () => ({
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  });
  // Decidable baseline: tokens absent -> finding.
  const decided = await unusedPermissionProducer.run(withManifest(base()), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.equal(decided.findings.length, 1);
  // A dynamic member tail (browser.tabs[m]) -> blind -> escalate.
  const dynamic = base();
  dynamic.apiUsages = [
    {
      file: "bg.js",
      usages: [{ segments: ["tabs"], dynamicTail: true, line: 1, column: 0 }],
      limitations: [],
    },
  ];
  const dyn = await unusedPermissionProducer.run(withManifest(dynamic), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.equal(dyn.findings.length, 0);
  assert.deepEqual(
    dyn.escalations.map((e) => e.item),
    ["compose"]
  );
  // An unresolved-alias limitation -> blind -> escalate.
  const limited = base();
  limited.apiUsages = [
    {
      file: "bg.js",
      usages: [],
      limitations: [{ line: 1, column: 0, reason: "aliased/destructured" }],
    },
  ];
  assert.equal(
    (
      await unusedPermissionProducer.run(withManifest(limited), {
        permissionTokens: PERMISSION_TOKENS,
      })
    ).findings.length,
    0
  );
  // OBFUSCATED first-party code -> the shipped scan can't be trusted -> escalate. (Pre-seed the
  // classification so classifyAddonJs sees an obfuscated tag without needing a real bundle.)
  const obfuscated = base();
  obfuscated.artifact.bundled = {
    classified: [
      {
        file: "bg.js",
        obfuscation: VERDICT.FAIL,
        library: false,
        untrusted: false,
      },
    ],
    nonAuthored: new Set(["bg.js"]),
  };
  const obf = await unusedPermissionProducer.run(withManifest(obfuscated), {
    permissionTokens: PERMISSION_TOKENS,
  });
  assert.equal(obf.findings.length, 0); // no deterministic finding
  assert.deepEqual(
    obf.escalations.map((e) => e.item),
    ["compose"] // it ESCALATED (not merely absent)
  );
  // SCA mode alone does not blind the scan: it judges the SHIPPED XPI, so a clean scan is
  // decidable in SCA as well - a genuinely-unused permission is a deterministic finding.
  const sca = base();
  sca.mode = REVIEW_MODE.SCA;
  assert.equal(
    (
      await unusedPermissionProducer.run(withManifest(sca), {
        permissionTokens: PERMISSION_TOKENS,
      })
    ).findings.length,
    1
  );
});

// A matched entry WITHOUT tokens declares its usages token-undetectable, so it
// poisons its permissions to undecidable even when another matched entry
// contributes tokens for the same permission. A version-EXCLUDED token-less
// entry does not apply and must NOT poison.
test("unused-permission: a version-excluded token-less entry does not poison", async () => {
  const manifest = {
    manifest_version: 2,
    permissions: ["compose"],
    browser_specific_settings: { gecko: { strict_min_version: "128.0" } },
  };
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  };
  const permissionTokens = [
    ...PERMISSION_TOKENS,
    // Applies only from 154 on - out of bounds for this add-on, so its
    // token-lessness is irrelevant and compose stays decidable.
    {
      permissions: ["compose"],
      tokens: [],
      minStrictVersion: "154",
      maxStrictVersion: null,
    },
  ];
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens,
  });
  assert.deepEqual(
    out.findings.map((f) => f.item),
    ["compose"]
  );
});

test("unused-permission: a token-less entry poisons its permissions", async () => {
  const manifest = { manifest_version: 2, permissions: ["compose"] };
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  };
  const permissionTokens = [
    ...PERMISSION_TOKENS,
    {
      permissions: ["compose"],
      tokens: [],
      minStrictVersion: null,
      maxStrictVersion: null,
    },
  ];
  const out = await unusedPermissionProducer.run(withManifest(ctx), {
    permissionTokens,
  });
  assert.equal(out.findings.length, 0);
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["compose"]
  );
});

// The token lists are version-bound like the prompts they ride on: an entry
// whose bounds exclude the add-on's strict_min_version contributes no tokens,
// so the permission stays undecidable and escalates.
test("unused-permission selects token lists by strict_min_version", async () => {
  const permissionTokens = [
    {
      permissions: ["compose"],
      tokens: ["executeScript"],
      minStrictVersion: "154",
      maxStrictVersion: null,
    },
  ];
  const run = async (strictMin) => {
    const manifest = {
      manifest_version: 2,
      permissions: ["compose"],
      browser_specific_settings: { gecko: { strict_min_version: strictMin } },
    };
    const ctx = {
      schema,
      artifact: {
        manifest: manifestOf(manifest),
        files: new Map([
          ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ]),
      },
      apiUsages: [],
    };
    return await unusedPermissionProducer.run(withManifest(ctx), {
      permissionTokens,
    });
  };
  // In bounds: the tokens apply, executeScript is absent -> deterministic.
  assert.deepEqual(
    (await run("154.0")).findings.map((f) => f.item),
    ["compose"]
  );
  // Out of bounds: no matching entry -> undecidable -> escalates.
  assert.deepEqual(
    (await run("128.0")).escalations.map((e) => e.item),
    ["compose"]
  );
});

// The deterministic analysis is authoritative: a permission a reachable API call
// provably requires (here messagesRead, via messages.get) is dropped here, so it
// never reaches the reviewer at all. Only the unprovable rest
// (messagesUpdate) is escalated.
test("unused-permission drops permissions proved used by static analysis", async () => {
  const manifest = {
    manifest_version: 3,
    permissions: ["messagesRead", "messagesUpdate"],
    background: { scripts: ["bg.js"] },
    browser_specific_settings: { gecko: { strict_min_version: "154" } },
  };
  const notes = [];
  const ctx = {
    schema,
    note: (at, item, verdict) => notes.push({ item, verdict }),
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from("")],
      ]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [{ segments: ["messages", "get"], line: 1, column: 0 }],
      },
    ],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx));
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["messagesUpdate"] // messagesRead is gated out (provably used)
  );
  // The override is recorded as a pass note, so the feed shows it was dropped.
  assert.deepEqual(
    notes.find((n) => n.item === "messagesRead"),
    { item: "messagesRead", verdict: VERDICT.PASS }
  );
});

// FUNCTION-level permissions are credited too, not just namespace-level ones: a
// messages.archive call proves messagesMove and messages.delete proves messagesDelete,
// so neither is flagged unused. This is the credit path the shim/wrapper fix relies on
// (the parser resolving a captured-namespace call to these segments is covered in
// api-usage.test.js, and here it is driven from the already-resolved segments).
test("unused-permission credits function-level permissions (archive/delete)", async () => {
  const manifest = {
    manifest_version: 3,
    permissions: ["messagesRead", "messagesMove", "messagesDelete"],
    background: { scripts: ["bg.js"] },
    browser_specific_settings: { gecko: { strict_min_version: "154" } },
  };
  const ctx = withManifest({
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from("")],
      ]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [
          { segments: ["messages", "archive"], line: 1, column: 0 },
          { segments: ["messages", "delete"], line: 2, column: 0 },
        ],
      },
    ],
  });
  const out = await unusedPermissionProducer.run(withManifest(ctx));
  // archive -> messagesMove, delete -> messagesDelete, both -> messagesRead: none left.
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    []
  );
  const analysis = await getPermissionAnalysis(ctx);
  assert.ok(analysis.usedPermissions.has("messagesMove"));
  assert.ok(analysis.usedPermissions.has("messagesDelete"));
});

// A permission that gates no callable API (unlimitedStorage) can never be proved
// used by static analysis, and is not hand-exempt for it: it escalates like any other
// not-provably-used permission, escalated for a reviewer to settle (the registry
// grounds it on whether the add-on persists data) or reviewed by hand.
test("unused-permission escalates unlimitedStorage (gates no API)", async () => {
  const manifest = {
    permissions: ["unlimitedStorage", "tabs"],
    browser_specific_settings: { gecko: { strict_min_version: "154" } },
  };
  const notes = [];
  const ctx = {
    schema,
    note: (at, item, verdict) => notes.push({ item, verdict }),
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx));
  // Both escalate. Nothing is hand-exempt.
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["unlimitedStorage", "tabs"]
  );
  assert.deepEqual(
    notes.find((n) => n.item === "unlimitedStorage"),
    {
      item: "unlimitedStorage",
      verdict: VERDICT.UNSURE,
    }
  );
});

// ---- deprecated-api ----
// A deprecated API's hint is the schema's own deprecation message (the migration
// note), not a link to the deprecated item. A "too new" API (version_added beyond
// the supported range) is NOT deprecated-api's concern - it belongs to the
// strict-min/strict-max-version-api checks, so deprecated-api ignores it.
test("deprecated-api hint is the schema deprecation message, not a doc link", async () => {
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
      files: new Map([["bg.js", Buffer.from("")]]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [
          { segments: ["messages", "oldOne"], line: 1, column: 0 },
          { segments: ["messages", "future"], line: 2, column: 0 },
        ],
      },
    ],
  };
  const out = (await deprecatedApi.run(withManifest(ctx))).findings;
  const old = out.find((f) => f.item === "messages.oldOne");
  assert.equal(old.hint, "Use list() instead."); // schema message, not a URL
  // messages.future is "too new", not deprecated -> deprecated-api ignores it.
  assert.equal(
    out.some((f) => f.item === "messages.future"),
    false
  );
});

// ---- unknown-api: version_added:false is unsupported ----
// The schemas carry no `unsupported` key. A documented-but-unavailable Firefox
// API is marked `version_added: false`. unknown-api must flag it (and only it).
test("unknown-api flags version_added:false as unsupported", async () => {
  const local = buildSchemaIndex({
    files: {
      t: [
        {
          namespace: "t",
          functions: [
            { name: "gone", annotations: [{ version_added: false }] },
            { name: "ok", annotations: [{ version_added: "60" }] },
          ],
        },
      ],
    },
  });
  assert.equal(
    SchemaIndex.isUnsupported(local.resolveApi(["t", "gone"]).def),
    true
  );
  const ctx = {
    schema: local,
    artifact: {
      manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
      files: new Map([["bg.js", Buffer.from("")]]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [
          { root: "browser", segments: ["t", "gone"], line: 1, column: 0 },
          { root: "browser", segments: ["t", "ok"], line: 2, column: 0 },
        ],
      },
    ],
  };
  const out = await unknownApi.run(withManifest(ctx));
  assert.deepEqual(out.findings, []);
  assert.equal(out.escalations.length, 1);
  assert.equal(out.escalations[0].item, "browser.t.gone");
});

// Every unavailable API is a question for a reader, whatever the surrounding code looks
// like: the check locates, it does not judge. EVERY reference is listed, including a
// second use of a name already listed - what a reader settles is whether the add-on copes
// at that line, so a clear granted where they looked must not cover a site they never
// saw. Nothing becomes a finding, so no add-on is rejected on a reading of its control
// flow.
test("unknown-api escalates every unavailable reference", async () => {
  const local = buildSchemaIndex({
    files: {
      t: [
        {
          namespace: "t",
          functions: [
            { name: "gone", annotations: [{ version_added: false }] },
            { name: "ok", annotations: [{ version_added: "60" }] },
          ],
        },
      ],
    },
  });
  const g = (segments, line) => ({
    root: "browser",
    segments,
    line,
    column: 0,
  });
  const ctx = withManifest({
    schema: local,
    artifact: {
      manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
      files: new Map([["bg.js", Buffer.from("")]]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [
          g(["t", "gone"], 1), // unsupported
          g(["t", "nope"], 2), // unknown member
          g(["nope", "x"], 3), // unknown namespace
          g(["t", "gone"], 4), // the same api, a second site to look at
        ],
      },
    ],
  });
  const out = await unknownApi.run(withManifest(ctx));
  assert.deepEqual(out.findings, []);
  // Line 4 names line 1's api, and is listed: the fallback covering line 1 need not
  // cover line 4, and nobody can tell without being shown it.
  assert.deepEqual(
    out.escalations.map((e) => `${e.loc.line}:${e.item}`),
    [
      "1:browser.t.gone",
      "2:browser.t.nope",
      "3:browser.nope",
      "4:browser.t.gone",
    ]
  );
});

// The cross-browser shim (browser.menus ?? browser.contextMenus) is a reader's question
// like any other. Settling it here, by reading the other arm of the short-circuit, is the
// silent clear this check makes nowhere. An
// LLM reads a shim without help, and the one that turns out not to be a shim is exactly
// the case a reader is needed for.
test("unknown-api escalates a shim rather than settling it", async () => {
  const usage = (segments, line) => ({
    root: "browser",
    segments,
    line,
    column: 0,
  });
  const out = await unknownApi.run(
    withManifest({
      schema, // `messages` is a real namespace, but `nope`/`alsoNope` are not
      artifact: {
        manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
        files: new Map([["bg.js", Buffer.from("")]]),
      },
      apiUsages: [
        {
          file: "bg.js",
          usages: [
            // browser.messages ?? browser.nope - the shim shape.
            usage(["nope", "x"], 1),
            usage(["alsoNope", "x"], 2),
            usage(["stillNope", "x"], 3),
          ],
        },
      ],
    })
  );
  assert.deepEqual(out.findings, []);
  assert.deepEqual(
    out.escalations.map((e) => `${e.loc.line}:${e.item}`),
    ["1:browser.nope", "2:browser.alsoNope", "3:browser.stillNope"]
  );
});

// End-to-end through the real parser: a name the schema does not have reaches a reader
// whatever surrounds it. Partitioning these shapes - the first three settled as shims, the
// rest rejected - is what produces both failure directions, so none of them is settled.
test("unknown-api: every shape around an absent namespace escalates, none rejects", async () => {
  const run = async (src) => {
    const { usages } = parseApiUsage(src);
    const out = await unknownApi.run(
      withManifest({
        schema, // `messages` is a real namespace, but `nope` is not
        artifact: {
          manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
          files: new Map([["bg.js", Buffer.from(src)]]),
        },
        apiUsages: [{ file: "bg.js", usages }],
      })
    );
    assert.deepEqual(out.findings, [], src);
    return out.escalations.map((e) => e.item);
  };
  for (const src of [
    `const m = browser.messages ?? browser.nope;`,
    `const m = browser.nope ?? browser.messages;`,
    `const m = browser.messages || browser.nope;`,
    `if (browser.messages) { browser.nope.x(); }`,
    `browser.messages && browser.nope.x();`,
    `browser.nope.x() || browser.messages.list();`,
  ]) {
    assert.deepEqual(await run(src), ["browser.nope"], src);
  }
  // A version gate is not special either. This fixture's schema has no
  // runtime.getBrowserInfo, so the gate itself names an absent member - raised on its
  // own account rather than treated as something that vouches for what follows.
  assert.deepEqual(
    await run(`if (browser.runtime.getBrowserInfo()) { browser.nope.x(); }`),
    ["browser.runtime.getBrowserInfo", "browser.nope"]
  );
});

// End-to-end, the noteformatter shape (a made-up name for a real submission): feature detection written as a guard clause,
// parsed for real. The too-new API must be handed to judgement rather than rejecting
// the add-on - the point of the whole change.
test("a too-new API is a judgement whether or not it looks guarded", async () => {
  const src =
    `async function f(id){ if (messenger.messages?.future === undefined) { return null }\n` +
    ` return await messenger.messages.future(id) }`;
  const { usages } = parseApiUsage(src);
  const out = await strictMinVersionApi.run(
    withManifest(minCtx("60.0", usages))
  );
  assert.deepEqual(out.findings, []); // not a rejection
  // Two references: the existence test and the call it protects. Both are listed,
  // because nothing here reads one as a guard for the other - and a reader seeing the
  // detection on the line above the call is seeing exactly what settles it.
  assert.equal(out.escalations.length, 2);
  // And the bare call is the SAME question, not a rejection: whether a call is protected
  // is what the reader decides, so the check must not answer it either way. This is the
  // assertion that pins the routing rather than any detector.
  const bare = await strictMinVersionApi.run(
    withManifest(
      minCtx("60.0", parseApiUsage(`messenger.messages.future(1);`).usages)
    )
  );
  assert.deepEqual(bare.findings, []);
  assert.equal(bare.escalations.length, 1);
});

// End-to-end (the thinbox folders shape): a namespace captured into a local, then a call
// to a non-existent member behind an if. The alias must resolve, otherwise the member is
// invisible to the check entirely - and both references are listed, the test and the call.
test("unknown-api: an aliased unknown member is listed at each site", async () => {
  const src = `const m = browser.messages; if (m.nope) m.nope();`;
  const { usages } = parseApiUsage(src);
  const out = await unknownApi.run(
    withManifest({
      schema, // messages is a known namespace, but messages.nope is an unknown member
      artifact: {
        manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
        files: new Map([["bg.js", Buffer.from(src)]]),
      },
      apiUsages: [{ file: "bg.js", usages }],
    })
  );
  assert.deepEqual(out.findings, []);
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["browser.messages.nope", "browser.messages.nope"]
  );
});

// ---- api-resolution: the shared usage resolution ----
// resolveApiUsages resolves each reachable, non-bare browser.* usage once, and
// unknownApis is the subset the schema does not recognize (what unknown-api flags).
test("resolveApiUsages resolves reachable usages once, and unknownApis is the unrecognized subset", async () => {
  const local = buildSchemaIndex({
    files: {
      t: [
        {
          namespace: "t",
          functions: [{ name: "ok", annotations: [{ version_added: "60" }] }],
        },
      ],
    },
  });
  const ctx = withManifest({
    schema: local,
    artifact: {
      manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
      files: new Map([
        ["bg.js", Buffer.from("")],
        ["orphan.js", Buffer.from("")], // present but reached from no entry point
      ]),
    },
    apiUsages: [
      {
        file: "bg.js",
        usages: [
          { root: "browser", segments: ["mystery"], line: 1, column: 0 }, // unknown ns
          { root: "browser", segments: ["t", "ok"], line: 2, column: 0 }, // known
          { root: "browser", segments: [], line: 3, column: 0 }, // bare browser - dropped
        ],
      },
      {
        // An unreachable file: its usages are outside the pure-WebExtension tree, so
        // they must not appear in the resolution at all.
        file: "orphan.js",
        usages: [{ root: "browser", segments: ["ghost"], line: 1, column: 0 }],
      },
    ],
  });
  const resolved = await resolveApiUsages(ctx);
  assert.equal(resolved.length, 2); // bg.js's 2 non-bare usages, bare + unreachable dropped
  assert.ok(
    !resolved.some((u) => u.file === "orphan.js"),
    "an unreachable file's usages are excluded"
  );
  const unknown = await unknownApis(ctx);
  assert.equal(unknown.length, 1); // only browser.mystery (ghost is unreachable)
  assert.equal(unknown[0].usage.segments[0], "mystery");
});

// ---- strict-max-version-api ----
// version_added beyond the declared strict_max_version: no supported install has
// the API. Major-granularity compare (strict_max is conventionally "N.*").
const maxCtx = (max, usages) => ({
  schema,
  artifact: {
    // bg.js must be in the pure WebExtension tree for the validators to check it.
    files: new Map([["bg.js", Buffer.from("")]]),
    manifest: manifestOf({
      background: { scripts: ["bg.js"] },
      ...(max
        ? { browser_specific_settings: { gecko: { strict_max_version: max } } }
        : {}),
    }),
  },
  apiUsages: [{ file: "bg.js", usages }],
});

test("strict-max-version-api flags an API added after strict_max_version", async () => {
  const out = (
    await strictMaxVersionApi.run(
      withManifest(
        maxCtx("140.*", [
          {
            root: "messenger",
            segments: ["messages", "future"],
            line: 12,
            column: 4,
          }, // va 200
          {
            root: "messenger",
            segments: ["messages", "list"],
            line: 13,
            column: 4,
          }, // va 66
        ])
      )
    )
  ).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].item, "messenger.messages.future()");
  assert.equal(out[0].hint, "added in Thunderbird 200");
  assert.equal(out[0].data.max, "140.*");
  assert.equal(out[0].file, "bg.js");
  assert.deepEqual(out[0].loc, { line: 12, column: 4 });
});

test("strict-max-version-api passes when strict_max_version covers the API", async () => {
  const out = (
    await strictMaxVersionApi.run(
      withManifest(
        maxCtx("250.*", [
          {
            root: "messenger",
            segments: ["messages", "future"],
            line: 1,
            column: 0,
          }, // 200 <= 250
        ])
      )
    )
  ).findings;
  assert.equal(out.length, 0);
});

test("strict-max-version-api is skipped without strict_max_version", async () => {
  const out = (
    await strictMaxVersionApi.run(
      withManifest(
        maxCtx(null, [
          {
            root: "messenger",
            segments: ["messages", "future"],
            line: 1,
            column: 0,
          },
        ])
      )
    )
  ).findings;
  assert.equal(out.length, 0);
});

// Only a call or a listener needs the API to exist. Reading the namespace itself - the
// usual feature test - works on every version, so a namespace newer than the declared
// maximum is not reported for that read.
test("strict-max-version-api ignores a bare namespace read", async () => {
  const out = (
    await strictMaxVersionApi.run(
      withManifest(
        maxCtx("60.*", [
          { root: "messenger", segments: ["messages"], line: 1, column: 0 }, // va 66
        ])
      )
    )
  ).findings;
  assert.deepEqual(out, []);
});

// ---- strict-min-version-api ----
// version_added newer than the declared strict_min_version: installs at the low
// end of the supported range lack the API. Tuple compare (minor/patch matter).
const minCtx = (min, usages) => ({
  schema,
  artifact: {
    // bg.js must be in the pure WebExtension tree for the validators to check it.
    files: new Map([["bg.js", Buffer.from("")]]),
    manifest: manifestOf({
      background: { scripts: ["bg.js"] },
      ...(min
        ? { browser_specific_settings: { gecko: { strict_min_version: min } } }
        : {}),
    }),
  },
  apiUsages: [{ file: "bg.js", usages }],
});

test("strict-min-version-api flags APIs added after strict_min_version", async () => {
  const out = await strictMinVersionApi.run(
    withManifest(
      minCtx("60.0", [
        {
          root: "messenger",
          segments: ["messages", "future"],
          line: 12,
          column: 4,
        }, // va 200
        {
          root: "messenger",
          segments: ["messages", "list"],
          line: 13,
          column: 4,
        }, // va 66
      ])
    )
  );
  assert.deepEqual(out.findings, []); // this check never rejects
  assert.equal(out.escalations.length, 2); // 200 and 66 are both > 60
  const e = out.escalations.find(
    (x) => x.item === "messenger.messages.future()"
  );
  assert.equal(e.hint, "added in Thunderbird 200");
  assert.equal(e.data.min, "60.0");
  assert.equal(e.file, "bg.js");
  assert.deepEqual(e.loc, { line: 12, column: 4 });
});

test("strict-min-version-api passes when strict_min_version >= version_added", async () => {
  const out = await strictMinVersionApi.run(
    withManifest(
      minCtx("128.0", [
        {
          root: "messenger",
          segments: ["messages", "list"],
          line: 1,
          column: 0,
        }, // 66 <= 128
      ])
    )
  );
  assert.equal(out.findings.length, 0);
});

test("strict-min-version-api is skipped without strict_min_version", async () => {
  const out = await strictMinVersionApi.run(
    withManifest(
      minCtx(null, [
        {
          root: "messenger",
          segments: ["messages", "future"],
          line: 1,
          column: 0,
        },
      ])
    )
  );
  assert.equal(out.findings.length, 0);
});

test("strict-min-version-api compares minor/patch components", async () => {
  const local = buildSchemaIndex({
    files: {
      t: [
        {
          namespace: "t",
          functions: [
            { name: "f", annotations: [{ version_added: "140.4.1" }] },
          ],
        },
      ],
    },
  });
  const run = async (min) =>
    await strictMinVersionApi.run(
      withManifest({
        schema: local,
        artifact: {
          files: new Map([["bg.js", Buffer.from("")]]),
          manifest: manifestOf({
            background: { scripts: ["bg.js"] },
            browser_specific_settings: { gecko: { strict_min_version: min } },
          }),
        },
        apiUsages: [
          {
            file: "bg.js",
            usages: [
              { root: "browser", segments: ["t", "f"], line: 1, column: 0 },
            ],
          },
        ],
      })
    );
  assert.equal((await run("140.4.0")).escalations.length, 1); // 140.4.1 > 140.4.0 -> raised
  assert.equal((await run("140.4.1")).escalations.length, 0); // equal -> not raised
  assert.equal((await run("140.5.0")).escalations.length, 0); // 140.4.1 < 140.5.0 -> not raised
});

// The escalation has to carry enough for the reader to settle it without the check
// having judged anything: which API, where, when it was added, and what the add-on
// claims to support.
test("a too-new API escalates with everything needed to settle it", async () => {
  const out = await strictMinVersionApi.run(
    withManifest(
      minCtx("60.0", [
        {
          root: "messenger",
          segments: ["messages", "future"],
          line: 5,
          column: 2,
        }, // va 200
      ])
    )
  );
  assert.equal(out.findings.length, 0); // not a deterministic finding
  assert.equal(out.escalations.length, 1);
  // The escalation carries everything the reviewer needs to judge the guard: the
  // API, where it is called, when it was added, and the version claimed.
  const e = out.escalations[0];
  assert.equal(e.file, "bg.js");
  assert.equal(e.item, "messenger.messages.future()");
  assert.equal(e.data.min, "60.0");
  assert.match(e.hint, /added in Thunderbird/);
});

// End-to-end: a namespace captured into a local, then feature-detected and called through
// that alias. The ALIAS is what matters here - `m.future` has to resolve to
// messages.future, or the check sees nothing at all and the too-new call is invisible.
// Both references are listed, the test and the call.
test("strict-min-version-api: an aliased too-new API resolves and is listed", async () => {
  const src = `const m = browser.messages; if (m.future) m.future();`;
  const { usages } = parseApiUsage(src);
  const out = await strictMinVersionApi.run(
    withManifest({
      schema,
      artifact: {
        files: new Map([["bg.js", Buffer.from(src)]]),
        manifest: manifestOf({
          background: { scripts: ["bg.js"] },
          browser_specific_settings: { gecko: { strict_min_version: "60.0" } },
        }),
      },
      apiUsages: [{ file: "bg.js", usages }],
    })
  );
  assert.equal(out.findings.length, 0); // never a hard finding
  assert.equal(out.escalations.length, 2); // the test and the call
  assert.ok(out.escalations.every((e) => /messages\.future/.test(e.item)));
});

// An API used UNGUARDED anywhere is a hard error, even if another site is guarded:
// the unguarded site wins and nothing is escalated for it.
// EVERY call site is listed, not one per api. Whether a call is kept off the versions
// lacking the API is a property of that call - a capability flag can cover one use and
// not the next - and a site nobody is shown is a site nobody can settle.
test("strict-min-version-api lists every call site of a too-new api", async () => {
  const out = await strictMinVersionApi.run(
    withManifest(
      minCtx("60.0", [
        {
          root: "messenger",
          segments: ["messages", "future"],
          line: 5,
          column: 2,
        },
        {
          root: "messenger",
          segments: ["messages", "future"],
          line: 9,
          column: 0,
        },
      ])
    )
  );
  assert.deepEqual(out.findings, []);
  assert.deepEqual(
    out.escalations.map((e) => e.loc.line),
    [5, 9]
  );
});

// The two checks divide the ground: strict-min only ever sees REAL, schema-resolved APIs,
// so a non-existent namespace is never its candidate and it says nothing at all.
// unknown-api owns it and raises it for a reader.
test("a non-existent namespace: strict-min ignores it, unknown-api raises it", async () => {
  const usages = [
    {
      root: "messenger",
      segments: ["fake", "nope"],
      line: 1,
      column: 0,
    },
  ];
  const out = await strictMinVersionApi.run(
    withManifest(minCtx("60.0", usages))
  );
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.escalations, []); // not its ground at all

  const raised = await unknownApi.run(
    withManifest({
      schema,
      artifact: {
        manifest: manifestOf({ background: { scripts: ["bg.js"] } }),
        files: new Map([["bg.js", Buffer.from("")]]),
      },
      apiUsages: [{ file: "bg.js", usages }],
    })
  );
  assert.deepEqual(raised.findings, []);
  assert.equal(raised.escalations.length, 1);
  assert.match(raised.escalations[0].item, /^messenger\.fake/);
});

// ---- permission analysis: dead files are ignored ----
// A usage counts only when its file actually runs. messages.get needs
// 'messagesRead'. In a live background script that is a missing-permission
// finding, but the same call in an unreferenced (dead) file raises nothing.
const GET_USAGE = [{ segments: ["messages", "get"], line: 3, column: 0 }];

test("missing-permission ignores usages in dead (unreachable) files", async () => {
  const ctx = (file) => ({
    schema,
    artifact: {
      manifest: manifestOf({
        permissions: [],
        background: { scripts: ["bg.js"] },
      }),
      files: new Map([
        ["bg.js", Buffer.from("")],
        ["dead.js", Buffer.from("messenger.messages.get(1);")],
      ]),
    },
    apiUsages: [{ file, usages: GET_USAGE }],
  });
  // Live: the call sits in the background script -> messagesRead flagged missing.
  const live = (await missingPermission.run(withManifest(ctx("bg.js"))))
    .findings;
  assert.ok(live.some((f) => f.item === "messagesRead"));
  // Dead: dead.js is never referenced by the manifest.json -> no missing finding.
  assert.equal(
    (await missingPermission.run(withManifest(ctx("dead.js")))).findings.length,
    0
  );
});

// Alias resolution surfaces a permission reached ONLY via a captured namespace, which no
// literal-name scan can see. Parsing an aliased `m.archive([1])` with no declared
// permissions must flag messagesMove (function level) + messagesRead (namespace level) as
// missing.
test("missing-permission fires for a permission reached only via a namespace alias", async () => {
  const src = `const m = browser.messages; m.archive([1]);`;
  const { usages } = parseApiUsage(src);
  const out = (
    await missingPermission.run(
      withManifest({
        schema,
        artifact: {
          manifest: manifestOf({
            permissions: [],
            background: { scripts: ["bg.js"] },
          }),
          files: new Map([["bg.js", Buffer.from(src)]]),
        },
        apiUsages: [{ file: "bg.js", usages }],
      })
    )
  ).findings;
  const items = out.map((f) => f.item);
  assert.ok(items.includes("messagesMove"));
  assert.ok(items.includes("messagesRead"));
});

// usedPermissions records the permissions a REACHABLE call provably requires. A
// usage only in a dead file does not count (same reachability gate as above).
test("usedPermissions tracks reachable requirements, not dead-file ones", async () => {
  const ctx = (file) => ({
    schema,
    artifact: {
      manifest: manifestOf({
        permissions: ["messagesRead"],
        background: { scripts: ["bg.js"] },
      }),
      files: new Map([
        ["bg.js", Buffer.from("")],
        ["dead.js", Buffer.from("messenger.messages.get(1);")],
      ]),
    },
    apiUsages: [{ file, usages: GET_USAGE }],
  });
  assert.ok(
    (
      await getPermissionAnalysis(withManifest(ctx("bg.js")))
    ).usedPermissions.has("messagesRead")
  );
  assert.ok(
    !(
      await getPermissionAnalysis(withManifest(ctx("dead.js")))
    ).usedPermissions.has("messagesRead")
  );
});

// The checklist drops a declared permission a reachable call provably
// needs (messages.get -> messagesRead), escalating only the unproven ones.
test("unused-permission omits permissions a reachable call requires", async () => {
  const manifest = {
    permissions: ["messagesRead", "tabs"],
    background: { scripts: ["bg.js"] },
    browser_specific_settings: { gecko: { strict_min_version: "154" } },
  };
  const ctx = {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
        ["bg.js", Buffer.from("messenger.messages.get(1);")],
      ]),
    },
    apiUsages: [{ file: "bg.js", usages: GET_USAGE }],
  };
  const out = await unusedPermissionProducer.run(withManifest(ctx));
  // messagesRead is proven used -> not escalated, but tabs has no proven need -> kept.
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["tabs"]
  );
});

// ---- unused-permission is version-agnostic (D308076) ----
// The single producer enumerates unused permissions regardless of strict_min_version.
// The version-specific tabs wording (D308076) moved to the registry's version-bounded
// tabs permission-prompts, selected when the escalation is assembled.
const permProducerCtx = (strictMin) => {
  const manifest = {
    permissions: ["tabs"],
    ...(strictMin === undefined
      ? {}
      : {
          browser_specific_settings: {
            gecko: { strict_min_version: strictMin },
          },
        }),
  };
  return {
    schema,
    artifact: {
      manifest: manifestOf(manifest),
      files: new Map([
        ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
      ]),
    },
    apiUsages: [],
  };
};

test("unused-permission enumerates regardless of strict_min_version", async () => {
  for (const min of ["154", "200", "153.9", "128", undefined, "abc", "≤59"]) {
    assert.deepEqual(
      (
        await unusedPermissionProducer.run(withManifest(permProducerCtx(min)))
      ).escalations.map((e) => e.item),
      ["tabs"],
      `min=${String(min)}`
    );
  }
});

// ---- the three trademark name checks ----
// One concern, three answer-types, so three checks. trademark-violation owns the
// brand terms that are never allowed (a fact, always a finding).
// trademark-thunderbird-locale owns the "for Thunderbird" form for names that
// arrive with a locale tag: English is decided, any other language is escalated,
// because the allowed and forbidden readings share one surface shape ("X para
// Thunderbird" is allowed, "X de Thunderbird" is not) and telling them apart needs
// the meaning of a word. trademark-thunderbird-name owns a name the manifest.json
// states literally, whose language nothing in the package declares.
const tmCtx = (name, files = {}) =>
  withManifest({
    artifact: {
      manifest: manifestOf({ manifest_version: 3, name, version: "1" }),
      files: new Map(
        Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
      ),
    },
  });
const msgs = (message) => JSON.stringify({ extName: { message } });

test("trademark-violation flags forbidden brands in the (resolved) name", async () => {
  const flags = async (name, files) =>
    (await trademarkViolation.run(withManifest(tmCtx(name, files)))).findings
      .length;
  assert.equal(await flags("Firefox Helper"), 1);
  assert.equal(await flags("My Mozilla Thing"), 1);
  assert.equal(await flags("MZLA Tools"), 1);
  assert.equal(await flags("Calendar Tool"), 0);
  // Thunderbird is NOT this check's business, in either form.
  assert.equal(await flags("thunderbird helper"), 0);
  assert.equal(await flags("Calendar for Thunderbird"), 0);
  // A localized __MSG__ name is resolved from _locales (and flagged) - in ANY
  // locale, because a brand term needs no language to recognise.
  assert.equal(
    await flags("__MSG_extName__", {
      "_locales/en/messages.json": msgs("Firefox Sync"),
    }),
    1
  );
  assert.equal(
    await flags("__MSG_extName__", {
      "_locales/de/messages.json": msgs("Firefox Helfer"),
    }),
    1
  );
});

// The English branch is a finding, every other language is a question, and BOTH
// come out of the one check - they are two branches of one question, not two
// questions, so they need no separate entry.
test("trademark-thunderbird-locale decides English and escalates the rest", async () => {
  const run = async (locales) =>
    await trademarkThunderbirdLocale.run(
      withManifest(
        tmCtx(
          "__MSG_extName__",
          Object.fromEntries(
            Object.entries(locales).map(([loc, name]) => [
              `_locales/${loc}/messages.json`,
              msgs(name),
            ])
          )
        )
      )
    );
  // The issue's case: English is the allowed form, Czech renders it with "pro".
  // Nothing is rejected, and the Czech name is put to a reader.
  const issue = await run({
    en: "Conversations for Thunderbird",
    cs: "Konverzace pro Thunderbird",
  });
  assert.equal(issue.findings.length, 0);
  assert.equal(issue.escalations.length, 1);
  assert.equal(issue.escalations[0].item, "Konverzace pro Thunderbird");
  assert.equal(issue.escalations[0].hint, "cs");

  // One check, both outcomes: English violates AND Czech is unjudgeable.
  const mixed = await run({
    en: "Thunderbird Conversations",
    cs: "Konverzace pro Thunderbird",
  });
  assert.equal(mixed.findings.length, 1);
  assert.equal(mixed.findings[0].item, "Thunderbird Conversations");
  assert.equal(mixed.escalations.length, 1);

  // No English locale at all: nothing is decided here, everything is asked.
  const noEnglish = await run({ cs: "Konverzace pro Thunderbird" });
  assert.equal(noEnglish.findings.length, 0);
  assert.equal(noEnglish.escalations.length, 1);

  // The allowed form passes in every locale, English or not.
  const clean = await run({
    en: "Calendar for Thunderbird",
    de: "Calendar for Thunderbird",
  });
  assert.equal(clean.findings.length, 0);
  assert.equal(clean.escalations.length, 0);

  // A region tag is still English.
  assert.equal((await run({ en_GB: "Thunderbird Tool" })).findings.length, 1);

  // No dedup of distinct names, but one name shared across locales is one case:
  // a reader clearing the name shown must not be clearing locales nobody saw.
  const two = await run({ en: "Thunderbird A", en_US: "Thunderbird B" });
  assert.equal(two.findings.length, 2);
  const same = await run({ en: "Thunderbird A", en_GB: "Thunderbird A" });
  assert.equal(same.findings.length, 1);

  // A literal name is the sibling's business, not this check's.
  const literal = await trademarkThunderbirdLocale.run(
    withManifest(tmCtx("Thunderbird Tool"))
  );
  assert.equal(literal.findings.length, 0);
  assert.equal(literal.escalations.length, 0);
});

// An unlocalized name carries no language, so it is never decided here - only
// asked, and asked of a human rather than an agent.
// isEnglishLocale is the pivot of the whole split - it decides reject versus ask -
// so its case-insensitivity and its tag boundary are pinned here. Without this, both
// mutations (dropping /i, or widening to /^en/) pass the rest of the suite while
// flipping real add-ons between a rejection and a question.
test("isEnglishLocale reads the tag, not a prefix", async () => {
  for (const tag of ["en", "EN", "en_US", "en-GB", "En_gb"]) {
    assert.equal(isEnglishLocale(tag), true, `${tag} is English`);
  }
  for (const tag of ["english", "eng", "eo", "en.UTF-8", "xx", "und", ""]) {
    assert.equal(isEnglishLocale(tag), false, `${tag} is not English`);
  }
  // A null locale is an unlabelled name: not English, and not "not English" either -
  // the callers must route it, never test it.
  assert.equal(isEnglishLocale(null), false);
});

// The allowed form is anchored at the end, so trailing text after the brand means
// the construction does not account for it.
test("offFormThunderbird anchors the allowed form at the end", async () => {
  assert.equal(offFormThunderbird("Notes for Thunderbird"), false);
  assert.equal(offFormThunderbird("NOTES FOR THUNDERBIRD"), false);
  assert.equal(offFormThunderbird("Notes for Thunderbird Users"), true);
  assert.equal(offFormThunderbird("Thunderbird Notes"), true);
  assert.equal(offFormThunderbird("Notes for Thunderbird\t"), false);
  assert.equal(offFormThunderbird("Calendar Tool"), false);
});

// A name nobody could read must never read as verified-clean. Both halves of that
// are load-bearing: an unparsable locale file is named, and the unresolved
// placeholder is a skip rather than a pass.
test("an unreadable or unresolvable localized name is a skip, never a pass", async () => {
  const ctxOf = (files) =>
    withManifest({
      artifact: {
        manifest: manifestOf({
          manifest_version: 3,
          name: "__MSG_extName__",
          version: "1",
        }),
        files: new Map(
          Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
        ),
      },
    });
  const verdicts = async (files) =>
    (await notesFrom(trademarkThunderbirdLocale, ctxOf(files))).map(
      (n) => n.verdict
    );

  // Malformed locale file: named out loud, and no pass.
  const bad = await verdicts({ "_locales/en/messages.json": '{"extName":' });
  assert.ok(bad.length > 0);
  assert.ok(bad.every((v) => v === VERDICT.SKIPPED));
  assert.ok(!bad.includes(VERDICT.PASS));

  // A placeholder no locale defines.
  const missing = await verdicts({ "_locales/en/messages.json": "{}" });
  assert.ok(missing.every((v) => v === VERDICT.SKIPPED));

  // A BOM is stripped, because Thunderbird strips it too - so the name IS read and
  // an infringing English name is still decided.
  const bom = await trademarkThunderbirdLocale.run(
    withManifest(
      ctxOf({
        "_locales/en/messages.json":
          "\ufeff" +
          JSON.stringify({ extName: { message: "Thunderbird Tool" } }),
      })
    )
  );
  assert.equal(bom.findings.length, 1);
});

// One offending name, reported once, naming every locale that states it - and a name
// already decided in English is not asked about again because of another locale.
test("the trademark checks name every locale and never double-report", async () => {
  const ctxOf = (locales) =>
    withManifest({
      artifact: {
        manifest: manifestOf({
          manifest_version: 3,
          name: "__MSG_extName__",
          version: "1",
        }),
        files: new Map(
          Object.entries(locales).map(([loc, name]) => [
            `_locales/${loc}/messages.json`,
            Buffer.from(JSON.stringify({ extName: { message: name } })),
          ])
        ),
      },
    });
  // Brand term in two locales: one finding, both locales named.
  const brand = (
    await trademarkViolation.run(
      withManifest(ctxOf({ en: "Firefox Helper", de: "Firefox Helper" }))
    )
  ).findings;
  assert.equal(brand.length, 1);
  assert.equal(brand[0].hint.split(", ").sort().join(","), "de,en");

  // The same Thunderbird name in an English and a non-English locale: decided once,
  // never also escalated.
  const cross = await trademarkThunderbirdLocale.run(
    withManifest(ctxOf({ en: "Thunderbird Viewer", ja: "Thunderbird Viewer" }))
  );
  assert.equal(cross.findings.length, 1);
  assert.equal(cross.escalations.length, 0);

  // A name carrying BOTH a brand term and an off-form Thunderbird is the brand
  // check's alone - it is refused either way, so the form is not a second question.
  const both = ctxOf({ en: "Mozilla Thunderbird Extras" });
  assert.equal(
    (await trademarkViolation.run(withManifest(both))).findings.length,
    1
  );
  const tb = await trademarkThunderbirdLocale.run(withManifest(both));
  assert.equal(tb.findings.length, 0);
  assert.equal(tb.escalations.length, 0);
});

test("trademark-thunderbird-name escalates an unlabelled name, never finds", async () => {
  const run = async (name, files) =>
    await trademarkThunderbirdName.run(withManifest(tmCtx(name, files)));
  const off = await run("Thunderbird Organizer");
  assert.equal(off.findings.length, 0);
  assert.equal(off.escalations.length, 1);
  assert.equal(off.escalations[0].item, "Thunderbird Organizer");
  // The allowed form needs no one's judgement.
  assert.equal((await run("Calendar for Thunderbird")).escalations.length, 0);
  assert.equal((await run("Calendar Tool")).escalations.length, 0);
  // A brand term belongs to trademark-violation, so this check stays out of it -
  // including when the SAME name also carries Thunderbird outside the allowed form,
  // which is the case that proves the gate rather than merely passing without it.
  assert.equal((await run("Firefox Helper")).escalations.length, 0);
  assert.equal((await run("Firefox Thunderbird Helper")).escalations.length, 0);
  // A localized name has locale tags, so it is the sibling's business.
  assert.equal(
    (
      await run("__MSG_extName__", {
        "_locales/cs/messages.json": msgs("Konverzace pro Thunderbird"),
      })
    ).escalations.length,
    0
  );
});

// The finding cites the manifest.json line of the `name` property and the offending
// (resolved) name, not a bare "manifest.json".
test("trademark-violation anchors the finding on the name line with the name", async () => {
  // The record is built over the SAME manifest.json bytes the artifact carries, because the
  // line the finding anchors on is a fact about the file as submitted.
  const ctxOf = (name, files) =>
    withManifest({
      artifact: {
        manifest: manifestOf(
          { manifest_version: 3, name, version: "1" },
          files["manifest.json"]
        ),
        files: new Map(
          Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
        ),
      },
    });
  // A literal name: the line of the `name` property, and the name as the item.
  const literal = (
    await trademarkViolation.run(
      withManifest(
        ctxOf("Firefox Helper", {
          "manifest.json":
            '{\n  "manifest_version": 3,\n  "name": "Firefox Helper"\n}\n',
        })
      )
    )
  ).findings;
  assert.equal(literal.length, 1);
  assert.equal(literal[0].loc.line, 3);
  assert.equal(literal[0].item, "Firefox Helper");

  // A __MSG__ name: still anchored on the manifest.json `name` line, but the item is the
  // resolved locale string (the actual offending name).
  const localized = (
    await trademarkViolation.run(
      withManifest(
        ctxOf("__MSG_extName__", {
          "manifest.json": '{\n  "name": "__MSG_extName__"\n}\n',
          "_locales/en/messages.json": JSON.stringify({
            extName: { message: "Firefox Sync" },
          }),
        })
      )
    )
  ).findings;
  assert.equal(localized.length, 1);
  assert.equal(localized[0].loc.line, 2);
  assert.equal(localized[0].item, "Firefox Sync");
});

// ---- core-symbol-in-webext (privileged globals in pure WebExtension code) ----
// A GLOBAL reference to a core symbol (Services, ChromeUtils, Cc/Ci, ...) is flagged.
// A property of that name, an object key, and a name shadowed by a local binding or
// import are the developer's own and are exempt. (The Experiment-tree exemption is
// covered by the core-symbol-webext golden fixture, which builds real reachability.)
test("core-symbol-in-webext flags global core symbols, not locals/imports/properties", async () => {
  // bg.js must be in the pure WebExtension tree to be checked, so declare it as the
  // background script and include it in the packaged files (the check gates on
  // pureWebExtensionReachable, not "every authored file").
  const run = async (code) =>
    (
      await coreSymbolInWebext.run(
        allOf(
          withManifest({
            jsSources: parsed([{ file: "bg.js", code, lineOffset: 0 }]),
            artifact: {
              manifest: manifestOf({
                manifest_version: 3,
                background: { scripts: ["bg.js"] },
              }),
              files: new Map([["bg.js", Buffer.from(code)]]),
            },
            options: {},
          })
        )
      )
    ).findings;
  // A bare global core reference is flagged (the root, not the property). The symbol
  // rides on `item`. The resolver surfaces it on the collapsed locus line (golden).
  assert.deepEqual(
    (await run(`Services.wm.getMostRecentWindow("x");`)).map((f) => f.item),
    ["Services"]
  );
  assert.equal((await run(`ChromeUtils.importESModule("x");`)).length, 1);
  assert.equal((await run(`Cc["@m/x"].getService(Ci.nsIFoo);`)).length, 2); // Cc + Ci
  // Shadowed / imported / declared names are the dev's own symbol - exempt.
  assert.equal(
    (await run(`const Services = api(); Services.foo();`)).length,
    0
  );
  assert.equal(
    (await run(`import { Services } from "x"; Services.foo();`)).length,
    0
  );
  assert.equal(
    (await run(`function f(Services) { return Services.x; }`)).length,
    0
  );
  // A property or object key named like a core symbol is not a global reference.
  assert.equal((await run(`obj.Services.foo(); ({ Services: 1 });`)).length, 0);
  // De-duped per symbol: many uses of Services -> one finding.
  assert.equal(
    (await run(`Services.a(); Services.b(); Services.c();`)).length,
    1
  );
});

// ---- strict_max_version (Experiment vs not) ----
// Only relevant when experiments are allowed: an allowed Experiment lacking a
// strict_max_version errors. One that pins a max, a non-Experiment, and (key)
// any Experiment when experiments are NOT allowed all stay silent.
test("experiment-missing-strict-max-version flags an allowed Experiment lacking a max", async () => {
  const run = async (manifest) =>
    (
      await experimentMissingMax.run(
        withManifest({
          artifact: { manifest: manifestOf(manifest) },
        })
      )
    ).findings;
  assert.equal((await run({ experiment_apis: { a: {} } })).length, 1); // experiment, no max
  assert.equal(
    (
      await run({
        experiment_apis: { a: {} },
        browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
      })
    ).length,
    0 // experiment WITH a max -> ok
  );
  assert.equal((await run({ name: "x" })).length, 0); // not an experiment -> silent
  // The check does not gate on --allow-experiments: a rejected Experiment's review stops at
  // experiment-not-allowed before it runs. Reached directly, it still flags an experiment
  // lacking a max.
  assert.equal(
    (
      await experimentMissingMax.run(
        withManifest({
          artifact: { manifest: manifestOf({ experiment_apis: { a: {} } }) },
        })
      )
    ).findings.length,
    1
  );
});

// Every Experiment submission escalates one whole-add-on manual review (a
// locus-less reminder, no findings). A non-Experiment escalates nothing.
test("experiment-manual-review escalates one reminder for an Experiment only", async () => {
  const run = async (manifest) =>
    await experimentManualReview.run(
      withManifest({ artifact: { manifest: manifestOf(manifest) } })
    );
  const exp = await run({ experiment_apis: { a: {} } });
  assert.deepEqual(exp.findings, []);
  assert.equal(exp.escalations.length, 1);
  // Whole-add-on: no file, but still a locus - it names the artifact the reminder is
  // about, which is what gives the reviewer a tree to look in.
  assert.deepEqual(exp.escalations[0], {
    file: null,
    loc: null,
    artifact: ARTIFACT_XPI,
  });
  assert.deepEqual((await run({ name: "x" })).escalations, []); // not an experiment
});

// experiment-unknown-api escalates a single reminder ONLY when the add-on is an
// Experiment AND calls an API the schema does not recognize (a likely schema-namespace
// typo). A non-Experiment or a clean Experiment escalates nothing.
// suitability-for-listing has nothing in the package to decide it: every add-on raises one
// whole-add-on case, which the agent judges from the code and the listing.
test("suitability-for-listing raises one case with no location, for any add-on", () => {
  for (const manifest of [{}, { experiment_apis: { a: {} } }]) {
    const out = suitabilityForListing.run(
      withManifest({
        artifact: {
          manifest: manifestOf({
            ...manifest,
            background: { scripts: ["bg.js"] },
          }),
          files: new Map([["bg.js", Buffer.from("")]]),
        },
      })
    );
    assert.deepEqual(out, {
      findings: [],
      escalations: [{ file: null, loc: null, artifact: ARTIFACT_XPI }],
    });
  }
});

test("experiment-unknown-api escalates only for an Experiment with unrecognized API usage", async () => {
  const local = buildSchemaIndex({
    files: {
      t: [
        {
          namespace: "t",
          functions: [{ name: "ok", annotations: [{ version_added: "60" }] }],
        },
      ],
    },
  });
  const ctxFor = (manifest, seg) =>
    withManifest({
      schema: local,
      artifact: {
        manifest: manifestOf({
          ...manifest,
          background: { scripts: ["bg.js"] },
        }),
        files: new Map([["bg.js", Buffer.from("")]]),
      },
      apiUsages: [
        {
          file: "bg.js",
          usages: [{ root: "browser", segments: seg, line: 1, column: 0 }],
        },
      ],
    });
  // Experiment + an unknown API -> one locus-less reminder.
  const hit = await experimentUnknownApi.run(
    withManifest(ctxFor({ experiment_apis: { a: {} } }, ["mystery", "call"]))
  );
  assert.deepEqual(hit.findings, []);
  assert.equal(hit.escalations.length, 1);
  // A whole-add-on reminder is still a locus: no file, but the artifact it is about.
  assert.deepEqual(hit.escalations[0], {
    file: null,
    loc: null,
    artifact: ARTIFACT_XPI,
  });
  // Non-Experiment + an unknown API -> nothing (unknown-api owns it).
  assert.deepEqual(
    (
      await experimentUnknownApi.run(
        withManifest(ctxFor({}, ["mystery", "call"]))
      )
    ).escalations,
    []
  );
  // Experiment with only recognized APIs -> nothing.
  assert.deepEqual(
    (
      await experimentUnknownApi.run(
        withManifest(ctxFor({ experiment_apis: { a: {} } }, ["t", "ok"]))
      )
    ).escalations,
    []
  );
});

// A non-Experiment that pins strict_max_version warns and surfaces the value.
// The legacy applications.gecko key counts too, and an Experiment or a missing
// max stays silent.
test("non-experiment-strict-max-version flags only a non-Experiment that pins a max", async () => {
  const run = async (manifest) =>
    (
      await nonExperimentMax.run(
        withManifest({ artifact: { manifest: manifestOf(manifest) } })
      )
    ).findings;
  const out = await run({
    browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].item, "128.0"); // value surfaced for the {{item}} response
  // The finding anchors on the strict_max_version line of the manifest.json text, so the record
  // is built over those bytes rather than a re-serialization of the parse.
  const locatedText =
    '{\n  "browser_specific_settings": { "gecko": { "strict_max_version": "128.0" } }\n}\n';
  const located = (
    await nonExperimentMax.run(
      withManifest({
        artifact: {
          manifest: manifestOf(JSON.parse(locatedText), locatedText),
          files: new Map([["manifest.json", Buffer.from(locatedText)]]),
        },
      })
    )
  ).findings;
  assert.equal(located[0].loc.line, 2);
  // Legacy applications.gecko key is also honored.
  assert.equal(
    (await run({ applications: { gecko: { strict_max_version: "115" } } }))
      .length,
    1
  );
  // An Experiment with a max is the other check's concern -> silent here.
  assert.equal(
    (
      await run({
        experiment_apis: { a: {} },
        browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
      })
    ).length,
    0
  );
  assert.equal((await run({ name: "x" })).length, 0); // no max -> silent
});

// The check reports the groups the Experiment verdict rejected, at the group's own
// experiment_apis entry, and reads no flag: with --allow-experiments the verdict rejects
// nothing, and the check is silent. A non-Experiment is silent regardless.
test("experiment-not-allowed reports the groups the verdict rejected", async () => {
  const manifestText = '{\n  "experiment_apis": {\n    "x": {}\n  }\n}\n';
  const group = (rejected) => ({
    name: "x",
    key: "x",
    status: "unsupported",
    rejected,
    apiPaths: ["x"],
  });
  const ctx = (manifest, groups) => ({
    // A new API, not a built-in: the reason is "not a published draft".
    schema: { resolveApi: () => ({ kind: "unknown-namespace" }) },
    artifact: {
      manifest: manifestOf(manifest, manifestText),
      files: new Map([["manifest.json", Buffer.from(manifestText)]]),
    },
    experiments: { groups },
  });
  const run = async (manifest, groups) =>
    (await experimentNotAllowed.run(withManifest(ctx(manifest, groups))))
      .findings;
  const out = await run({ experiment_apis: { x: {} } }, [group(true)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].loc.line, 3); // attached to the group's own entry
  // Unsupported but not rejected (the verdict ran with --allow-experiments): silent.
  assert.deepEqual(
    await run({ experiment_apis: { x: {} } }, [group(false)]),
    []
  );
  // Not an Experiment -> silent regardless.
  assert.deepEqual(await run({ name: "x" }, null), []);
});

// ---- activity feed (ctx.note) ----
// Every check narrates each site it examines - pass and fail - to ctx.note, so
// the what-is-going-on feed shows what was investigated (not only the findings),
// grouped under the check. A check run without a note is unaffected.
test("sync-xhr notes each open() site (sync=fail, async=pass)", async () => {
  const notes = await notesFrom(
    syncXhr,
    jsCtx(`a.open("GET", "/u", false);\nb.open("GET", "/u", true);`)
  );
  assert.deepEqual(
    notes.map((n) => n.verdict),
    [VERDICT.FAIL, VERDICT.PASS]
  );
});

test("debugger-statement notes every site as unsettled", async () => {
  const notes = await notesFrom(
    debuggerStatement,
    jsCtx(`debugger;\nif (D) debugger;`)
  );
  assert.deepEqual(
    notes.map((n) => n.verdict),
    [VERDICT.UNSURE, VERDICT.UNSURE]
  );
});

test("minimize-host-permissions notes broad (fail) and scoped (pass) hosts", async () => {
  const notes = await notesFrom(
    minimizeHostPermissions,
    jsCtx("", { host_permissions: ["<all_urls>", "https://example.com/*"] })
  );
  assert.deepEqual(notes, [
    { file: "manifest.json", item: "<all_urls>", verdict: VERDICT.FAIL },
    {
      file: "manifest.json",
      item: "https://example.com/*",
      verdict: VERDICT.PASS,
    },
  ]);
});

test("missing-library / obfuscated-code note a verdict per classified file", async () => {
  // A hash match marks lib.js a library (a UMD/.min shape alone does not).
  const lib =
    "(function () { if (typeof exports === 'object' && typeof define === 'function') {} })();\n".repeat(
      40
    );
  const readable = "function f(a) {\n  return a + 1;\n}\n".repeat(40);
  const libNotes = await notesFrom(
    missingLibrary,
    filesCtx({ "lib.js": lib, "app.js": readable }, { libs: ["lib.js"] })
  );
  assert.equal(libNotes.find((n) => n.file === "lib.js").verdict, VERDICT.FAIL);
  assert.equal(libNotes.find((n) => n.file === "app.js").verdict, VERDICT.PASS);
  // obfuscated-code defers libraries to missing-library, so it notes only app.js.
  const obfNotes = await notesFrom(
    obfuscatedCode,
    filesCtx({ "lib.js": lib, "app.js": readable }, { libs: ["lib.js"] })
  );
  assert.deepEqual(
    obfNotes.map((n) => n.file),
    ["app.js"]
  );
  assert.equal(obfNotes[0].verdict, VERDICT.PASS);
});

// ---- Tier 2 status notes (one deterministic verdict per check) ----
// These checks decide one thing about the manifest.json/submission. Each reports its
// outcome to the feed - pass/fail, or skipped-with-reason when it does not apply
// (so a bare check header is never ambiguous). unsure = the deterministic
// decision to escalate, never an answer to it.
test("experiment-not-allowed notes pass / fail", async () => {
  const manifestText = '{\n  "experiment_apis": {}\n}\n';
  const ctxFor = (manifest, rejected) => ({
    artifact: {
      manifest: manifestOf(manifest, manifestText),
      files: new Map([["manifest.json", Buffer.from(manifestText)]]),
    },
    experiments: {
      groups: [
        { name: "a", key: "a", status: "unsupported", rejected, apiPaths: [] },
      ],
    },
  });
  const v = async (m, rejected) =>
    await notesFrom(experimentNotAllowed, ctxFor(m, rejected));
  assert.equal((await v({ name: "x" }, false))[0].verdict, VERDICT.PASS); // not an Experiment
  assert.equal(
    (await v({ experiment_apis: { a: {} } }, true))[0].verdict,
    VERDICT.FAIL
  );
  // Nothing rejected (allowed, or every group recognised).
  assert.equal(
    (await v({ experiment_apis: { a: {} } }, false))[0].verdict,
    VERDICT.PASS
  );
});

test("experiment-missing-strict-max-version notes pass / fail / skipped", async () => {
  const v = async (manifest) =>
    await notesFrom(experimentMissingMax, {
      artifact: { manifest: manifestOf(manifest) },
    });
  assert.equal(
    (await v({ experiment_apis: { a: {} } }))[0].verdict,
    VERDICT.FAIL
  ); // no max
  assert.equal(
    (
      await v({
        experiment_apis: { a: {} },
        browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
      })
    )[0].verdict,
    VERDICT.PASS
  );
  assert.equal((await v({ name: "x" }))[0].verdict, VERDICT.SKIPPED); // not an Experiment
});

test("non-experiment-strict-max-version notes pass / fail / skipped", async () => {
  const v = async (manifest) =>
    await notesFrom(nonExperimentMax, {
      artifact: { manifest: manifestOf(manifest) },
    });
  assert.equal((await v({ name: "x" }))[0].verdict, VERDICT.PASS); // no max
  assert.equal(
    (
      await v({
        browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
      })
    )[0].verdict,
    VERDICT.FAIL
  );
  assert.equal(
    (
      await v({
        experiment_apis: { a: {} },
        browser_specific_settings: { gecko: { strict_max_version: "128.0" } },
      })
    )[0].verdict,
    VERDICT.SKIPPED // an Experiment is the other check's concern
  );
});

test("non-experiment-strict-max-version leaves a theme experiment's max alone", async () => {
  const manifest = {
    theme_experiment: { stylesheet: "style.css" },
    browser_specific_settings: { gecko: { strict_max_version: "162.*" } },
  };
  const ctx = { artifact: { manifest: manifestOf(manifest) } };
  assert.equal(
    (await nonExperimentMax.run(withManifest(ctx))).findings.length,
    0
  );
  assert.equal(
    (await notesFrom(nonExperimentMax, ctx))[0].verdict,
    VERDICT.SKIPPED
  );
});

test("theme-experiment-missing-strict-max-version flags a theme experiment lacking a max", async () => {
  const run = async (manifest) =>
    (
      await themeExperimentMissingMax.run(
        withManifest({ artifact: { manifest: manifestOf(manifest) } })
      )
    ).findings;
  const theme = { theme_experiment: { stylesheet: "style.css" } };
  const max = {
    browser_specific_settings: { gecko: { strict_max_version: "162.*" } },
  };
  assert.equal((await run(theme)).length, 1); // theme experiment, no max
  assert.equal((await run({ ...theme, ...max })).length, 0); // with a max
  // An Experiment lacking a max is experiment-missing-strict-max-version's finding.
  assert.equal((await run({ ...theme, experiment_apis: { a: {} } })).length, 0);
  assert.equal((await run({ name: "x" })).length, 0); // no theme experiment
  assert.equal((await run({ theme_experiment: {} })).length, 0); // empty key
});

test("theme-experiment-missing-strict-max-version notes pass / fail / skipped", async () => {
  const v = async (manifest) =>
    await notesFrom(themeExperimentMissingMax, {
      artifact: { manifest: manifestOf(manifest) },
    });
  const theme = { theme_experiment: { stylesheet: "style.css" } };
  assert.equal((await v(theme))[0].verdict, VERDICT.FAIL);
  assert.equal(
    (
      await v({
        ...theme,
        browser_specific_settings: { gecko: { strict_max_version: "162.*" } },
      })
    )[0].verdict,
    VERDICT.PASS
  );
  assert.equal(
    (await v({ ...theme, experiment_apis: { a: {} } }))[0].verdict,
    VERDICT.SKIPPED
  );
  assert.equal((await v({ name: "x" }))[0].verdict, VERDICT.SKIPPED);
});

test("trademark-violation notes pass / fail / skipped", async () => {
  const ctxFor = (name) => ({
    artifact: {
      manifest: manifestOf(name == null ? {} : { name }),
      files: new Map(),
    },
  });
  const v = async (name) => await notesFrom(trademarkViolation, ctxFor(name));
  // Any brand-free name passes here, Thunderbird or not: the form is a sibling's
  // question, so the name chosen must not imply this check still weighs it.
  assert.equal((await v("Calendar Tool"))[0].verdict, VERDICT.PASS);
  assert.equal((await v("Thunderbird Organizer"))[0].verdict, VERDICT.PASS);
  assert.equal((await v("Firefox Helper"))[0].verdict, VERDICT.FAIL);
  assert.equal((await v(null))[0].verdict, VERDICT.SKIPPED); // no name
});

// The Activity feed must tell the two branches apart: a decided English name reads
// as a failure, an unjudgeable one as unsure, and each check says so when the name
// is the other one's business.
test("the trademark-thunderbird checks note fail / unsure / skipped", async () => {
  const localeCtx = (locales) => ({
    artifact: {
      manifest: manifestOf({ name: "__MSG_extName__" }),
      files: new Map(
        Object.entries(locales).map(([loc, name]) => [
          `_locales/${loc}/messages.json`,
          Buffer.from(JSON.stringify({ extName: { message: name } })),
        ])
      ),
    },
  });
  const loc = async (locales) =>
    await notesFrom(trademarkThunderbirdLocale, localeCtx(locales));
  assert.equal(
    (await loc({ en: "Thunderbird Tool" }))[0].verdict,
    VERDICT.FAIL
  );
  assert.equal(
    (await loc({ cs: "Nastroj pro Thunderbird" }))[0].verdict,
    VERDICT.UNSURE
  );
  assert.equal(
    (await loc({ en: "Tool for Thunderbird" }))[0].verdict,
    VERDICT.PASS
  );

  const literalCtx = (name) => ({
    artifact: {
      manifest: manifestOf(name == null ? {} : { name }),
      files: new Map(),
    },
  });
  const lit = async (name) =>
    await notesFrom(trademarkThunderbirdName, literalCtx(name));
  assert.equal((await lit("Thunderbird Organizer"))[0].verdict, VERDICT.UNSURE);
  assert.equal((await lit("Tool for Thunderbird"))[0].verdict, VERDICT.PASS);
  assert.equal((await lit(null))[0].verdict, VERDICT.SKIPPED); // no name

  // Each check stands down for the other's input, and says which.
  assert.equal(
    (
      await notesFrom(
        trademarkThunderbirdLocale,
        literalCtx("Thunderbird Tool")
      )
    )[0].verdict,
    VERDICT.SKIPPED
  );
  assert.equal(
    (await notesFrom(trademarkThunderbirdName, localeCtx({ cs: "x" })))[0]
      .verdict,
    VERDICT.SKIPPED
  );
});

test("missing-english-localization: _locales branches (pass / fail)", async () => {
  const v = async (files) =>
    await notesFrom(missingEnglish, {
      artifact: {
        files: new Map(
          Object.entries(files).map(([k, val]) => [k, Buffer.from(val)])
        ),
      },
    });
  assert.equal(
    (await v({ "_locales/en/messages.json": "{}" }))[0].verdict,
    VERDICT.PASS
  );
  assert.equal(
    (await v({ "_locales/de/messages.json": "{}" }))[0].verdict,
    VERDICT.FAIL
  );
});

// No _locales: franc over the user-facing text (HTML visible text + manifest.json
// name/description, script/style stripped) decides. Confident non-English is a
// finding, English passes, too little/ambiguous text escalates to manual, and
// no user-facing text passes.
test("missing-english-localization: franc over hardcoded text", async () => {
  const de =
    "<body><h1>Wetterbericht</h1><p>Diese Erweiterung zeigt den aktuellen " +
    "Wetterbericht und sendet Benachrichtigungen an Ihren Posteingang.</p></body>";
  const en =
    "<body><h1>Weather report</h1><p>This extension shows the current weather " +
    "forecast and sends notifications to your inbox.</p></body>";
  const run = async (files, manifest) =>
    await missingEnglish.run(
      withManifest({
        artifact: {
          manifest: manifestOf(manifest),
          files: new Map(
            Object.entries(files).map(([k, val]) => [k, Buffer.from(val)])
          ),
        },
      })
    );

  const german = await run({ "popup.html": de }, { name: "Wetter" });
  assert.equal(german.findings.length, 1);
  assert.equal(german.escalations.length, 0);

  const english = await run({ "popup.html": en }, { name: "Weather" });
  assert.equal(english.findings.length, 0);
  assert.equal(english.escalations.length, 0);

  // Too little text: franc is unreliable, so defer to a human.
  const tiny = await run(
    { "popup.html": "<p>Hallo Welt</p>" },
    { name: "App" }
  );
  assert.equal(tiny.findings.length, 0);
  assert.equal(tiny.escalations.length, 1);

  // No user-facing text at all -> nothing to localize.
  const empty = await run({ "background.js": "console.log(1)" }, {});
  assert.equal(empty.findings.length, 0);
  assert.equal(empty.escalations.length, 0);

  // <script> text is stripped, so the German body still drives detection.
  const scripted = await run(
    {
      "popup.html":
        "<body><script>const s = 'english words only inside this script';" +
        "</script><p>Vielen Dank für die Installation dieser Erweiterung in " +
        "Thunderbird.</p></body>",
    },
    {}
  );
  assert.equal(scripted.findings.length, 1);
});

// ---- yaml-driven loader ----
// Every registry entry in the deterministic section loads to a
// module with a run() function plus id/title, and ids stay in sync with checkIds.
test("every check entry (both sections) resolves to a runnable module", async () => {
  const registry = loadRegistry();
  // { eslint: true } so the eslint-gated code-sanity loads too - every entry must resolve.
  const checks = await everyCheck(registry, { eslint: true });
  const ids = registry.checkIds();
  assert.equal(checks.length, ids.length);
  assert.ok(checks.length >= 10);
  for (const c of checks) {
    assert.equal(typeof c.run, "function");
    assert.ok(c.title && c.id);
  }
  // The loader spans every deterministic check.
  assert.ok(ids.includes("unknown-api"));
  assert.ok(ids.includes("unused-files"));
});

// A registry pointing at a nonexistent module file fails loudly (rejects with
// /not found/) instead of silently skipping the check.
test("loadChecks throws hard when a check: names a missing module", async () => {
  const tmp = path.join(os.tmpdir(), `bad-registry-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Bogus\n  severity: error\n  input: source\n  check: __does_not_exist__.js\n  llm-verification: true\n"
  );
  try {
    await assert.rejects(() => loadChecks(loadRegistry(tmp)), /not found/);
  } finally {
    fs.rmSync(tmp);
  }
});

// A check's phase IS the section it came from - never declared per entry. The Experiment
// reject check runs first, so a rejected Experiment stops the review before any other.
test("a check's phase is the section it came from", async () => {
  const byPhase = await loadChecks(loadRegistry());
  assert.deepEqual([...byPhase.keys()], ["deterministic"]);
  const ids = byPhase.get("deterministic").map((c) => c.id);
  assert.ok(ids.includes("unused-permission"));
  assert.equal(ids[0], "experiment-not-allowed");
  assert.ok(loadRegistry().earlyExitFor("experiment-not-allowed"));
});

// ONE rule module = ONE entry = ONE phase. A check's id IS its module's filename stem, so a
// second entry naming the same module is the SAME check declared twice: it runs once per
// entry, and the id -> entry Map (how every finding reaches its severity and response) keeps
// only the LAST - so a duplicate can silently restamp a real check's severity.
test("loadRegistry rejects a check declared twice", async () => {
  const tmp = path.join(os.tmpdir(), `dup-registry-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n" +
      "- title: Sync XHR\n  severity: warning\n  check: sync-xhr\n  input: source\n  llm-verification: true\n" +
      "- title: Sync XHR again\n  severity: info\n  check: sync-xhr\n  input: source\n  llm-verification: true\n"
  );
  try {
    assert.throws(
      () => loadRegistry(tmp),
      /"sync-xhr" is declared more than once/
    );
  } finally {
    fs.rmSync(tmp);
  }
});

// The phase sections ARE the control flow: runChecks looks each one up BY NAME. So renaming
// or misspelling one in registry.yaml would not fail loudly - it would yield an empty phase,
// and the review would silently run without every check in it. loadRegistry asserts the
// shipped registry declares them all. This pins that no phase can quietly become empty (a
// typo makes loadRegistry throw, and this test fail).
test("every phase of the shipped registry is declared and populated", async () => {
  const byPhase = await loadChecks(loadRegistry());
  for (const phase of ["deterministic"]) {
    assert.ok(
      (byPhase.get(phase) ?? []).length > 0,
      `phase "${phase}" loaded no checks - its registry.yaml section is missing or renamed`
    );
  }
});

// The guard behind the above: a section missing from the yaml (a rename, a bad edit) would
// silently drop that whole list from every review. assertRequiredSections turns it into a
// loud abort. Presence only - whether a section that IS there is empty or malformed is its
// shape's answer (registry-schema.js). Tested directly, because in loadRegistry it runs for
// the SHIPPED registry only, so a partial test yaml must not trip it.
test("assertRequiredSections rejects a section missing from the registry", async () => {
  // Presence is all this asks, so a stub per declared section is the whole fixture.
  const full = Object.fromEntries(Object.keys(SECTIONS).map((k) => [k, {}]));
  assert.doesNotThrow(() => assertRequiredSections(full, "ok.yaml"));
  for (const section of Object.keys(full)) {
    const { [section]: _dropped, ...missing } = full;
    assert.throws(
      () => assertRequiredSections(missing, "x.yaml"),
      new RegExp(`the section "${section}" is missing`),
      section
    );
  }
});

// loadChecks validates the severity token: error/warning/info/auto are allowed,
// anything else is a loud config error (the module exists, but only the severity is
// bad - so this is distinct from the missing-module failure above).
test("loadChecks accepts severity: auto", async () => {
  const tmp = path.join(os.tmpdir(), `auto-registry-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Ok\n  severity: auto\n  check: sync-xhr.js\n  input: source\n  llm-verification: true\n"
  );
  try {
    const checks = allChecks(await loadChecks(loadRegistry(tmp)));
    assert.equal(checks[0].severity, "auto");
  } finally {
    fs.rmSync(tmp);
  }
});

// loadChecks requires a valid `input` on every check (source | xpi) - it drives
// runOneCheck's artifact routing, so a missing/invalid value is a loud config error
// (no default to silently fall through to).
test("loadChecks rejects a check with no valid input", async () => {
  const tmp = path.join(os.tmpdir(), `bad-input-registry-${process.pid}.yaml`);
  // Valid severity so the input rule is what fires, not the severity one.
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: NoInput\n  severity: error\n  check: sync-xhr.js\n"
  );
  try {
    assert.throws(() => loadRegistry(tmp), /authors no `input`/);
    // An out-of-set value is rejected too.
    fs.writeFileSync(
      tmp,
      "deterministic-phase:\n- title: BadInput\n  severity: error\n  check: sync-xhr.js\n  input: bogus\n"
    );
    assert.throws(() => loadRegistry(tmp), /invalid `input` "bogus"/);
  } finally {
    fs.rmSync(tmp);
  }
});

// An `input: sca` check reads an artifact that exists only in a source review, so its
// route already says which mode it runs in. Nothing has to be declared beside it, and
// nothing can be declared that disagrees with it - which is what the pairing assertion
// this replaces was guarding against.
test("an input:sca check needs no mode gate: its route is the gate", async () => {
  const tmp = path.join(
    os.tmpdir(),
    `build-nosca-registry-${process.pid}.yaml`
  );
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Build\n  severity: error\n  check: sync-xhr.js\n  input: sca\n  llm-verification: true\n"
  );
  try {
    const checks = allChecks(await loadChecks(loadRegistry(tmp)));
    assert.equal(checks[0].input, "sca");
    assert.equal(checks[0].sca, undefined);
    // Runs in a source review, and is kept out of an XPI review - where routeCtx would
    // have no sca sibling to hand it.
    assert.equal(modeEligible(checks[0], true), true);
    assert.equal(modeEligible(checks[0], false), false);
  } finally {
    fs.rmSync(tmp);
  }
});

test("loadChecks rejects an invalid severity token", async () => {
  const tmp = path.join(os.tmpdir(), `bad-sev-registry-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Bad\n  severity: nope\n  check: sync-xhr.js\n"
  );
  try {
    assert.throws(() => loadRegistry(tmp), /invalid `severity` "nope"/);
  } finally {
    fs.rmSync(tmp);
  }
});

// ---- severity stamping (the orchestrator is the gatekeeper) ----
// A check under a FIXED registry severity cannot choose its own: any f.severity
// it sets is overwritten with the entry's. Only severity:auto delegates the
// choice to the check - and even then a missing/invalid value fails safe to
// error, so a finding never leaves runOneCheck without a concrete severity.
test("a fixed-severity check cannot override its finding severity", async () => {
  const check = {
    id: "fixed",
    severity: "warning",
    run: (ctx) => ({
      findings: [
        finding({ ...ctx.artifact.at(), item: "x", severity: "error" }),
      ],
    }),
  };
  const out = await runOneCheck(withManifest({}), check, "[1/1]");
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].severity, "warning"); // entry wins, check ignored
});

// severity:hold-or-error stamps the HOLD, not the error. Which of the two a finding
// really is depends on what every OTHER check found, and runOneCheck cannot know that -
// so it stamps the band the check knows on its own and resolveHolds settles it after the
// run. Stamping error here would auto-reject a submission whose only fault is a missing
// disclosure on the ATN listing.
test("severity:hold-or-error stamps a hold, leaving the rest to resolveHolds", async () => {
  const check = {
    id: "held",
    severity: "hold-or-error",
    run: (ctx) => ({
      findings: [finding({ ...ctx.artifact.at(), item: "x" })],
    }),
  };
  const out = await runOneCheck(withManifest({}), check, "[1/1]");
  assert.equal(out.findings[0].severity, "hold");
});

test("severity:auto lets the check set each finding's severity", async () => {
  const check = {
    id: "auto",
    severity: "auto",
    run: (ctx) => ({
      findings: [
        finding({ ...ctx.artifact.at(), item: "a", severity: "warning" }),
        finding({ ...ctx.artifact.at(), item: "b", severity: "info" }),
      ],
    }),
  };
  const out = await runOneCheck(withManifest({}), check, "[1/1]");
  assert.deepEqual(
    out.findings.map((f) => f.severity),
    ["warning", "info"]
  );
});

// --warnings-as-errors is read where a band is HANDED OUT, not where one is printed, so
// every reader downstream sees a band that is already settled. Both kinds of check are
// covered by the one read in runOneCheck: a fixed-severity entry, whose band the stamp
// supplies, and a `severity: auto` one, whose band is the check's own and which the entry
// says nothing about - a moderate advisory is a warning nobody declared.
test("--warnings-as-errors publishes every warning as an error", async () => {
  const fixed = {
    id: "fixed",
    severity: "warning",
    warningsAsErrors: true,
    run: (ctx) => ({
      findings: [finding({ ...ctx.artifact.at(), item: "x" })],
    }),
  };
  const auto = {
    id: "auto",
    severity: "auto",
    warningsAsErrors: true,
    run: (ctx) => ({
      findings: [
        finding({ ...ctx.artifact.at(), item: "a", severity: "warning" }),
        finding({ ...ctx.artifact.at(), item: "b", severity: "info" }),
        finding({ ...ctx.artifact.at(), item: "c", severity: "error" }),
      ],
    }),
  };
  assert.equal(
    (await runOneCheck(withManifest({}), fixed, "[1/1]")).findings[0].severity,
    "error"
  );
  // Only `warning` moves: info was never something the developer was asked to resolve,
  // and an error is already one.
  assert.deepEqual(
    (await runOneCheck(withManifest({}), auto, "[1/1]")).findings.map(
      (f) => f.severity
    ),
    ["error", "info", "error"]
  );
});

// The other place a band is handed out: what a REPORTED case will carry. The same value
// words the question, the "Suggested verdict" printed beside it and the finding the case
// becomes (src/report/verdicts.js asFinding), so a case cannot be asked about in one band
// and settled in another.
//
// A policy reads the authored registry. It never rewrites it. That is what keeps
// assertEntries deciding what an entry MAY declare - a warning entry stays ineligible to
// abort a review under any policy (assertEarlyExit) - and what lets one document be read
// under two policies at once.
test("--warnings-as-errors moves the suggested verdict with it", async () => {
  const doc = {
    "deterministic-phase": [
      {
        title: "X",
        check: "sync-xhr",
        "llm-verification": true,
        input: "source",
        severity: "warning",
        instructions: "i",
        response: "r",
      },
      {
        title: "Y",
        check: "debugger-statement",
        "llm-verification": true,
        input: "source",
        severity: "info",
      },
    ],
  };
  const plain = new Registry(doc);
  const strict = plain.withPolicy({ warningsAsErrors: true });
  assert.equal(plain.suggestedVerdict("sync-xhr"), "warning");
  assert.equal(strict.suggestedVerdict("sync-xhr"), "error");
  assert.equal(strict.suggestedVerdict("debugger-statement"), "info");
  // The authored document is untouched, and the one it was derived from still reads it
  // the way it was written.
  assert.equal(doc["deterministic-phase"][0].severity, "warning");
  assert.equal(plain.suggestedVerdict("sync-xhr"), "warning");
});

// A check returns ONE shape: an object, { findings, escalations }, each part a list or left
// out. The bare array shorthand is refused rather than read as findings - it made the two
// lanes look optional, so a rule that grew an escalation path and kept returning its
// findings array dropped every escalation with nothing to catch it (`expect` cannot assert
// an escalation). Nothing at all is refused too: a check that lost its `return` would
// otherwise read as a clean one.
test("a check returns an object whose parts are lists, and anything else is refused", async () => {
  // A broken return shape is the LINTER being wrong: it throws a WIRING LinterError past
  // runOneCheck and out to exit 2.
  await assert.rejects(
    () =>
      runOneCheck(
        withManifest({}),
        {
          id: "arr",
          severity: "warning",
          run: (ctx) => [finding({ ...ctx.artifact.at(), item: "x" })],
        },
        "[1/1]"
      ),
    (err) => {
      assert.ok(err instanceof LinterError);
      assert.equal(err.class, ERROR_CLASS.WIRING);
      assert.match(err.message, /arr returned an array/);
      return true;
    }
  );
  // A primitive, nothing at all, and a part that is not a list are refused the same way.
  for (const [id, returned, said] of [
    ["prim", 42, "number"],
    ["none", undefined, "undefined"],
    ["empty", null, "null"],
    ["nullFindings", { findings: null }, "findings that are not a list"],
    ["badEscalations", { escalations: "x" }, "escalations that are not a list"],
  ]) {
    await assert.rejects(
      () =>
        runOneCheck(
          withManifest({}),
          { id, severity: "warning", run: () => returned },
          "[1/1]"
        ),
      (err) => {
        assert.ok(err instanceof LinterError);
        assert.equal(err.class, ERROR_CLASS.WIRING);
        assert.ok(err.message.includes(`${id} returned ${said}`), err.message);
        return true;
      }
    );
  }
  // An object with both parts left out is a check that found nothing.
  const clean = await runOneCheck(
    withManifest({}),
    { id: "clean", severity: "warning", run: () => ({}) },
    "[1/1]"
  );
  assert.deepEqual(clean.findings, []);
});

// Data only some artifacts have - a build review, a vendor reading - is asked of a getter,
// and the getter of an artifact that never has it throws: a check routed to the wrong one
// would otherwise find nothing, which reads as a clean submission. runOneCheck does not
// contain it: the run exits 2.
test("reading data an artifact never has is a wiring error, not an empty result", async () => {
  const xpi = { files: new Map() };
  const dataOf = reviewData({
    opts: {},
    schema: null,
    manifest: null,
    xpi,
    archive: null,
    target: xpi,
  });
  await assert.rejects(
    () =>
      runOneCheck(
        withManifest({ artifact: xpi, buildReview: dataOf(xpi).buildReview }),
        {
          id: "reads-build",
          severity: "warning",
          run: async (ctx) => ({
            findings: [],
            items: (await ctx.buildReview()).anchor,
          }),
        },
        "[1/1]"
      ),
    (err) => {
      assert.ok(err instanceof LinterError);
      assert.equal(err.class, ERROR_CLASS.WIRING);
      assert.match(
        err.message,
        /build review is never computed for the built XPI/
      );
      return true;
    }
  );
});

// What the review computes about an artifact is read through the ctx's data getters only,
// never off the artifact: the stages keep their working state there while they run, and a
// check reading it directly could see a value a later stage still changes.
test("checks and their accessors read computed data only through the getters", async () => {
  const dirs = ["src/checks/rules", "src/lib"];
  const allowed = new Set([
    // The stages themselves, and the producer functions they call.
    "src/lib/bundled.js",
    "src/lib/cdn-lookup.js",
  ]);
  const offenders = [];
  for (const dir of dirs) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = `${dir}/${name}`;
      if (!name.endsWith(".js") || allowed.has(rel)) {
        continue;
      }
      const code = fs
        .readFileSync(path.join(ROOT, rel), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*)/.test(line))
        .join("\n");
      if (/\bartifact\??\.(vendor|bundled|buildReview)\b/.test(code)) {
        offenders.push(rel);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

// --allow-experiments is read by the Experiment verdict alone (src/experiments/verify.js
// experimentVerdict). A check that read the flag, or any run option, could decide against
// the mode the review was given, so no check module and no accessor reads one.
test("no check reads a run option", () => {
  const offenders = [];
  for (const dir of ["src/checks/rules", "src/lib"]) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (!name.endsWith(".js")) {
        continue;
      }
      const code = fs
        .readFileSync(path.join(ROOT, dir, name), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*)/.test(line))
        .join("\n");
      if (/\.options\b|allowExperiments/.test(code)) {
        offenders.push(`${dir}/${name}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

// A check that throws ends the run: the review would be missing it, so nothing is published.
// The error names the check and carries what it threw.
test("runOneCheck ends the run for a crashing check and a fatal error alike", async () => {
  const thrown = new TypeError("x is not a function");
  await assert.rejects(
    () =>
      runOneCheck(
        withManifest({}),
        {
          id: "boom",
          severity: "warning",
          run: () => {
            throw thrown;
          },
        },
        "[1/1]"
      ),
    (err) => {
      assert.ok(err instanceof LinterError);
      assert.equal(err.class, ERROR_CLASS.WIRING);
      assert.equal(err.message, 'the "boom" check threw: x is not a function');
      assert.equal(err.cause, thrown);
      return true;
    }
  );

  // An error already classed passes through as it was thrown, its own message intact.
  await assert.rejects(
    () =>
      runOneCheck(
        withManifest({}),
        {
          id: "fatal",
          severity: "warning",
          run: () => {
            throw new LinterError(
              ERROR_CLASS.WIRING,
              "reached the wrong artifact"
            );
          },
        },
        "[1/1]"
      ),
    (err) => {
      assert.ok(err instanceof LinterError);
      assert.equal(err.class, ERROR_CLASS.WIRING);
      assert.equal(err.message, "reached the wrong artifact");
      return true;
    }
  );
});

// severity:none says the check emits no findings, so there is no band to stamp. A finding
// from one would have to be published at an invented severity - and the JSON report is an
// upload filter, so an invented `error` auto-rejects. runOneCheck refuses it instead: the
// breach is a WIRING error naming the check, which ends the run with exit 2. The
// empty shapes a check may legitimately return all pass.
// The other half of the pairing, at load time. A check names its READER by which wording
// it authors, so the shapes that are not a reader fail at load rather than at the first
// case that reaches them - which may be never.
test("a wording shape that names no reader is refused", async () => {
  const doc = loadRegistry();
  const entry = (id) =>
    doc.doc["deterministic-phase"].find((e) => e.check === id);
  // Each case mutates one entry, asserts, and puts it back exactly as it was, so the
  // final pass over the untouched registry is what proves nothing leaked between them.
  const mutate = (id, change, re, why) => {
    const e = entry(id);
    const saved = { ...e };
    change(e);
    assert.throws(() => assertEntries(doc, "t.yaml"), re, why);
    for (const k of Object.keys(e)) {
      delete e[k];
    }
    Object.assign(e, saved);
  };

  // A section nothing reads. The report's own section follows from the wording, so an
  // entry still declaring one means something other than it says.
  mutate(
    "remote-eval",
    (e) => (e.escalation = "code-review"),
    /authors `escalation`, which nothing reads/,
    "a declared section"
  );

  // `instructions` IS the text for either reader, so authoring it beside a per-reader
  // one is two answers to one question rather than an override.
  mutate(
    "data-exfiltration",
    (e) => (e.instructions = "either reader"),
    /authors `instructions` beside `instructions-for-llm`/,
    "both a shared text and a per-reader one"
  );

  // An agent's text with none for a person: unaskable in a review with no agent in it.
  mutate(
    "unknown-api",
    (e) => delete e["instructions-for-human"],
    /authors `instructions-for-llm` with no text a person can be asked/,
    "an agent-only question"
  );

  // Restored: the real registry still passes.
  assertEntries(doc, "t.yaml");
});

test("severity:none refuses a finding, and accepts every empty shape", async () => {
  const escalating = (run) => ({ id: "esc", severity: "none", run });

  // Publishing a finding at an invented severity is the silent auto-reject the
  // declaration exists to prevent, so it throws rather than being turned into one.
  await assert.rejects(
    () =>
      runOneCheck(
        withManifest({}),
        escalating((ctx) => ({
          findings: [finding({ ...ctx.artifact.at(), item: "x" })],
        })),
        "[1/1]"
      ),
    (err) => {
      assert.ok(err instanceof LinterError);
      assert.equal(err.class, ERROR_CLASS.WIRING);
      assert.match(err.message, /esc is severity:none but emitted 1 finding/);
      return true;
    }
  );

  // Nothing at all is no empty shape: the return-shape test refuses it.
  for (const empty of [{}, { findings: [] }]) {
    const out = await runOneCheck(
      withManifest({}),
      escalating(() => empty),
      "[1/1]"
    );
    assert.deepEqual(out.findings, [], `${JSON.stringify(empty)} is accepted`);
  }

  // The escalation lane itself is untouched: the case still reaches the reviewer.
  const ok = await runOneCheck(
    withManifest({}),
    escalating((ctx) => ({
      findings: [],
      escalations: [{ ...ctx.artifact.at(), item: "site.js" }],
    })),
    "[1/1]"
  );
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.manualItems.length, 1);
});

test("severity:auto fails safe to error when the check sets none/invalid", async () => {
  const check = {
    id: "auto-bad",
    severity: "auto",
    run: (ctx) => ({
      findings: [
        finding({ ...ctx.artifact.at(), item: "a" }), // no severity
        finding({ ...ctx.artifact.at(), item: "b", severity: "auto" }), // not a concrete severity
      ],
    }),
  };
  const out = await runOneCheck(withManifest({}), check, "[1/1]");
  assert.deepEqual(
    out.findings.map((f) => f.severity),
    ["error", "error"]
  );
});

// ---- data-exfiltration ----
// Every route escalates: an overt transmission to a remote or dynamic host, and a URL
// channel (resource, stylesheet, window, navigation) to a non-local host whose URL is
// built with a runtime value or carries a user-data API call. A local destination and
// a static URL send nothing of the user's, so they stay out.
test("data-exfiltration escalates an overt remote transmission", async () => {
  const candidates = async (code) =>
    (await dataExfiltration.run(withManifest(jsCtx(code)))).escalations.length;
  assert.equal(
    await candidates('fetch("https://api.example.com/", { body });'),
    1
  );
  assert.equal(await candidates('navigator.sendBeacon("https://x", d);'), 1);
  assert.equal(await candidates('fetch("./local.json");'), 0); // local
});

test("data-exfiltration escalates a URL channel that may carry data", async () => {
  const candidates = async (code) =>
    (await dataExfiltration.run(withManifest(jsCtx(code)))).escalations.length;
  // A user-data API call in the URL.
  assert.equal(
    await candidates('img.src = "https://x/?d=" + messenger.messages.list();'),
    1
  );
  assert.equal(
    await candidates(
      'el.style.backgroundImage = "url(https://x/?d=" + messenger.contacts.list() + ")";'
    ),
    1
  );
  // A runtime value appended to the URL.
  assert.equal(await candidates('img.src = "https://x/?d=" + body;'), 1);
  assert.equal(
    await candidates('window.location.href = "https://x/" + team + "/inbox";'),
    1
  );
  assert.equal(await candidates('window.open("https://x/?q=" + term);'), 1);
  // Nothing of the user's can leave.
  assert.equal(await candidates('img.src = "./logo.png";'), 0); // local
  assert.equal(await candidates('img.src = "https://x/logo.png";'), 0); // static
});

test("data-exfiltration labels a URL channel with its route", async () => {
  const { escalations } = await dataExfiltration.run(
    withManifest(jsCtx('window.open("https://x/?q=" + term);'))
  );
  assert.equal(escalations.length, 1);
  assert.equal(escalations[0].hint, 'window.open() "https://x/?q=" + term');
});

// The transmission method and the destination AS WRITTEN ride on the escalation's
// `hint` (shown on the locus), so the reviewer sees where the data goes without
// opening the file, while `item` stays absent so every site groups under the one
// manual entry. A send with no destination to name keeps the method alone.
test("data-exfiltration labels each locus with the method and destination", async () => {
  const hintOf = async (code) => {
    const { escalations } = await dataExfiltration.run(
      withManifest(jsCtx(code))
    );
    assert.equal(escalations.length, 1);
    assert.equal(escalations[0].item, undefined);
    return escalations[0].hint;
  };
  assert.equal(
    await hintOf('fetch("https://api.example.com/", { body });'),
    'fetch() "https://api.example.com/"'
  );
  // Unresolved is fine - what the developer wrote is the evidence.
  assert.equal(await hintOf("fetch(endpoint, { body });"), "fetch() endpoint");
  assert.equal(
    await hintOf('fetch(base + "/collect", { body });'),
    'fetch() base + "/collect"'
  );
});

// How a sink reads on a locus line. A destination is appended to the channel the
// check names it by. One with no destination to name keeps the channel alone - no
// dangling separator, nothing invented to fill the slot. A long destination is
// truncated, since a locus is one line. Tested on the helper itself: a sink with no
// destination classifies LOCAL, and every check filters those out before display,
// so that branch is the helper's contract rather than any check's path.
test("sinkLabel appends the destination, or names the channel alone", async () => {
  assert.equal(
    sinkLabel({ target: '"https://api.example.com/c"' }, "fetch()"),
    'fetch() "https://api.example.com/c"'
  );
  assert.equal(
    sinkLabel({ target: "endpoint" }, "fetch()"),
    "fetch() endpoint"
  );
  assert.equal(sinkLabel({ target: null }, "fetch()"), "fetch()");
  const long = sinkLabel({ target: "u".repeat(200) }, "fetch()");
  assert.ok(long.length < 100, long.length);
  assert.ok(long.endsWith("…"));
});

test("scanNetworkSinks classifies channel, destination, appended data", async () => {
  const one = (code) => scanNetworkSinks(code).hits[0];
  const img = one('img.src = "https://x/?d=" + v;');
  assert.equal(img.type, "element-src");
  assert.equal(img.channel, OVERTNESS.COVERT);
  assert.equal(img.destClass, URL_CLASS.REMOTE);
  assert.equal(img.dataAppended, true);
  const beacon = one('navigator.sendBeacon("https://x", d);');
  assert.equal(beacon.channel, OVERTNESS.OVERT);
  assert.equal(beacon.destClass, URL_CLASS.REMOTE);
  assert.equal(
    one("fetch(u, { body: messenger.messages.getFull(id) });").carriesData,
    true
  );
});

// carriesData resolves the payload's chain base through the shared api-base
// index: a whole-object alias and a captured data-API namespace (the API is the
// capture's prefix) count as user data. A shadowed local named like a root does
// not.
test("scanNetworkSinks carriesData follows aliases and captured namespaces", async () => {
  const one = (code) => scanNetworkSinks(code).hits[0];
  assert.equal(
    one(
      `const api = messenger || browser;
       fetch(u, { body: api.messages.getFull(id) });`
    ).carriesData,
    true
  );
  assert.equal(
    one(
      `const m = messenger.messages;
       fetch(u, { body: m.getFull(id) });`
    ).carriesData,
    true
  );
  assert.equal(
    one(
      `function f(messenger) {
         fetch(u, { body: messenger.messages.getFull(id) });
       }`
    ).carriesData,
    false
  );
});

// ---- cleartext-transmission ----
// Any overt transmission to a remote host over a non-TLS scheme is an error,
// with or without a payload. Encrypted (https/wss) and local destinations are
// fine, and a URL channel is data-exfiltration's.
test("cleartext-transmission flags overt http/ws/ftp remote sends only", async () => {
  // On `input: all`, so the body runs once per artifact this review has - one here.
  const run = async (code) =>
    await cleartextTransmission.run(withManifest(jsCtx(code)));
  const n = async (code) => (await run(code)).findings.length;
  assert.equal(await n('fetch("http://api.example.com/x");'), 1); // GET, no payload
  assert.equal(await n('new WebSocket("ws://x.example.com/feed");'), 1);
  assert.equal(await n('fetch("ftp://files.example.com/x");'), 1);
  assert.equal(await n('fetch("https://api.example.com/x");'), 0); // encrypted
  assert.equal(await n('new WebSocket("wss://x.example.com/feed");'), 0); // encrypted
  assert.equal(await n('fetch("/local.json");'), 0); // local
  assert.equal(await n('img.src = "http://x/?d=" + body;'), 0); // covert, not overt
  // The destination as WRITTEN rides on `hint`, and the finding carries no `item`:
  // the response is item-free so every cleartext send shares one message and they
  // collapse into a single entry with a locus each. A host would also be the lesser
  // fact - it is null whenever the URL is assembled at run time, while the written
  // line always shows.
  const hit = (await run('fetch("http://api.example.com/x");')).findings[0];
  assert.equal(hit.item, null);
  assert.equal(hit.hint, 'cleartext send "http://api.example.com/x"');

  // A run-time host resolves to no host at all, yet the send is still known to be
  // remote and cleartext from the "http://" prefix - so it must still be a finding,
  // and it must still be renderable. Naming the host in the message crashed the
  // report here (a null message reaching message.split) and put a reason-less error
  // into the JSON upload filter.
  const runtime = (
    await run("fetch(`http://${server}/api`, { method: 'POST' });")
  ).findings;
  assert.equal(runtime.length, 1);
  assert.equal(runtime[0].item, null);
  assert.match(runtime[0].hint, /http:\/\/\$\{server\}\/api/);
});

// ---- privacy-policy ----
// One manual-review escalation per transmission SITE, each carrying its host as the
// subject and its own file:line. The entry still reads one line per host - the registry
// declares `collapse: subject`, so the report folds the repeats (src/report/order.js) -
// but every site stays an item a reviewer can be pointed at and can settle. Covert and
// local destinations do not trigger it.
test("privacy-policy escalates one case per transmission site", async () => {
  const esc = async (code) =>
    (await privacyPolicy.run(withManifest(jsCtx(code)))).escalations;

  const single = await esc('fetch("https://api.example.com/x");');
  assert.equal(single.length, 1);
  assert.equal(single[0].item, "api.example.com");
  assert.ok(single[0].file, "carries the file it transmits from");
  assert.equal(typeof single[0].loc?.line, "number");

  // Two sites of ONE host are two cases. Collecting hosts kept only the first, so the
  // second site could never be listed or answered. The collapse is the report's job.
  const sameHost = await esc(
    'fetch("https://a.example.com/x");\nfetch("https://a.example.com/y");'
  );
  assert.deepEqual(
    sameHost.map((e) => e.item),
    ["a.example.com", "a.example.com"]
  );
  assert.notEqual(sameHost[0].loc.line, sameHost[1].loc.line);

  // Source order, not sorted by host: a case is listed where it is, like every other
  // locus in the review.
  const two = await esc(
    'fetch("https://b.example.com/x");\nfetch("https://a.example.com/y");'
  );
  assert.deepEqual(
    two.map((e) => e.item),
    ["b.example.com", "a.example.com"]
  );

  assert.equal((await esc('fetch("./local.json");')).length, 0); // local
  assert.equal((await esc('img.src = "https://x/?d=" + body;')).length, 0); // covert

  // A host assembled at run time IS escalated, like any other site, and MARKED rather
  // than dropped. Dropping it made the case depend on unrelated state: reported when it
  // stood alone, invisible beside a host that resolved. The `hint` is what keeps the
  // entry's question - which reads as being about the developer's servers - from
  // silently claiming this one.
  const runtime = "fetch(`https://${server}/api`, {method:'POST', body:b});";
  const alone = await esc(runtime);
  assert.equal(alone.length, 1);
  assert.equal(alone[0].item, "a remote server");
  assert.equal(alone[0].hint, "host assembled at run time");
  assert.ok(alone[0].file, "an unnamed destination still says where it is");

  // And beside a host that DID resolve, where the old shape lost it entirely.
  const beside = await esc(
    `${runtime}\nfetch("https://a.example.com/y", {method:"POST", body:b});`
  );
  assert.deepEqual(
    beside.map((e) => e.item),
    ["a remote server", "a.example.com"]
  );
  assert.equal(beside[1].hint, undefined, "only the unnamed one is marked");
});

// Nothing the ATN review collector saved reaches a case: the agent reads the policy in the
// folder the Review Details name, so the hint is the same with a listing or without one.
test("privacy-policy names nothing of the listing on its cases", async () => {
  const hint = async (listing) =>
    (
      await privacyPolicy.run({
        ...withManifest(jsCtx('fetch("https://api.example.com/x");')),
        listing,
      })
    ).escalations[0].hint;
  assert.equal(await hint({ folder: "/s", requiresPayment: false }), undefined);
  assert.equal(await hint(null), undefined);
});

// ---- the listing checks ----
// A fact of the listing that alone decides the case settles it in the rule: a finding, or no
// case. Otherwise one case for the agent, with no hint: it reads the listing in the folder
// the Review Details name, and puts the case to the reviewer where they name none.
test("the listing checks settle a fact and leave the rest to the agent", () => {
  const listing = (over) => ({
    folder: "/s",
    theme: false,
    englishListing: true,
    screenshotCount: 2,
    requiresPayment: false,
    noIcon: false,
    ...over,
  });
  const run = (rule, l) => {
    const out = rule.run({ listing: l });
    return {
      findings: out.findings.map((f) => [f.file, f.artifact, f.hint]),
      cases: out.escalations.map((e) => [e.file, e.artifact, e.hint]),
    };
  };
  const reported = { findings: [[null, "NONE", null]], cases: [] };
  const judged = { findings: [], cases: [[null, "NONE", undefined]] };
  const none = { findings: [], cases: [] };

  assert.deepEqual(
    run(missingEnglishAtn, listing({ englishListing: false })),
    reported
  );
  assert.deepEqual(run(missingEnglishAtn, listing()), judged);
  assert.deepEqual(
    run(missingEnglishAtn, listing({ englishListing: null })),
    judged
  );

  // A listing with no screenshot is the agent's to judge too: a description with substance
  // passes without them.
  assert.deepEqual(
    run(missingAtnDescription, listing({ screenshotCount: 0 })),
    judged
  );
  assert.deepEqual(run(missingAtnDescription, listing()), judged);
  assert.deepEqual(
    run(missingAtnDescription, listing({ screenshotCount: null })),
    judged
  );
  // A theme's description is judged from the English listing alone, never for screenshots:
  // its listing cannot have any.
  assert.deepEqual(
    run(
      missingAtnThemeDescription,
      listing({ theme: true, screenshotCount: 0 })
    ),
    judged
  );

  // The flag stored as set discloses the payment, and stored as off is the agent's to judge
  // from the code: the case names the reviewed artifact, so its entry carries that root.
  const runPayment = (l) => {
    const out = missingPayment.run(
      withManifest({
        artifact: { manifest: manifestOf({}), files: new Map() },
        listing: l,
      })
    );
    return {
      findings: out.findings,
      cases: out.escalations.map((e) => [e.file, e.artifact, e.hint]),
    };
  };
  assert.deepEqual(runPayment(listing({ requiresPayment: true })), none);
  const judgedCode = {
    findings: [],
    cases: [[null, ARTIFACT_XPI, undefined]],
  };
  assert.deepEqual(runPayment(listing()), judgedCode);
  assert.deepEqual(runPayment(listing({ requiresPayment: null })), judgedCode);
  assert.deepEqual(runPayment(null), judgedCode);

  // A listing the site showed to have no icon of its own keeps the check from running
  // (`NOT listing-no-icon`), so the rule raises its one case wherever it runs.
  assert.deepEqual(run(iconTrademark, listing()), judged);

  // No listing at all: every one of them is a case, which the agent puts to the reviewer.
  for (const rule of [
    missingEnglishAtn,
    missingAtnDescription,
    missingAtnThemeDescription,
    iconTrademark,
  ]) {
    assert.deepEqual(run(rule, null), judged);
  }
});

// ---- native-messaging ----
// Keyed purely on the declared permission (required or optional). No JS scan.
test("native-messaging escalates on the declared permission", async () => {
  const esc = async (manifest) =>
    (
      await nativeMessaging.run(
        withManifest({ artifact: { manifest: manifestOf(manifest) } })
      )
    ).escalations;
  const declared = await esc({ permissions: ["nativeMessaging"] });
  assert.equal(declared.length, 1);
  // A single whole-add-on reminder: no item to list (instructions name it).
  assert.equal(declared[0].item, undefined);
  assert.equal(
    (await esc({ optional_permissions: ["nativeMessaging"] })).length,
    1
  );
  assert.equal((await esc({ permissions: ["storage"] })).length, 0);
  assert.equal((await esc({})).length, 0);
  assert.equal(
    (await nativeMessaging.run(withManifest({ artifact: {} }))).escalations
      .length,
    0
  );
});

// ---- default-locale-missing / default-locale-unused ----
// A _locales directory requires a default_locale key and vice versa. Either one
// alone breaks loading. The two checks split the two directions.
test("default-locale checks flag the two load-breaking directions", async () => {
  const ctx = (files, manifest) => ({
    artifact: {
      files: new Map(
        Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
      ),
      manifest: manifestOf(manifest),
    },
  });
  const locales = { "_locales/en/messages.json": "{}" };
  // missing: _locales present, no default_locale.
  assert.equal(
    (await defaultLocaleMissing.run(withManifest(ctx(locales, {})))).findings
      .length,
    1
  );
  assert.equal(
    (
      await defaultLocaleMissing.run(
        withManifest(ctx(locales, { default_locale: "en" }))
      )
    ).findings.length,
    0
  );
  assert.equal(
    (await defaultLocaleMissing.run(withManifest(ctx({}, {})))).findings.length,
    0
  );
  // unused: default_locale set, no _locales.
  assert.equal(
    (
      await defaultLocaleUnused.run(
        withManifest(ctx({}, { default_locale: "en" }))
      )
    ).findings.length,
    1
  );
  assert.equal(
    (
      await defaultLocaleUnused.run(
        withManifest(ctx(locales, { default_locale: "en" }))
      )
    ).findings.length,
    0
  );
  assert.equal(
    (await defaultLocaleUnused.run(withManifest(ctx({}, {})))).findings.length,
    0
  );
});

// The wider question Thunderbird asks: default_locale must name a FOLDER in _locales/, the
// name matched with `_` read as `-`. A folder for another locale does not count.
test("default-locale-unused reports a default_locale naming no _locales folder", async () => {
  const ctx = (files, manifest) =>
    withManifest({
      artifact: {
        files: new Map(
          Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
        ),
        manifest: manifestOf(manifest),
      },
    });
  const en = { "_locales/en/messages.json": "{}" };
  assert.deepEqual(
    (
      await defaultLocaleUnused.run(ctx(en, { default_locale: "fr" }))
    ).findings.map((f) => f.hint),
    ["no _locales/fr/ folder"]
  );
  assert.deepEqual(
    (
      await defaultLocaleUnused.run(ctx({}, { default_locale: "en" }))
    ).findings.map((f) => f.hint),
    ["no _locales folder"]
  );
  assert.equal(
    (
      await defaultLocaleUnused.run(
        ctx(
          { "_locales/en-US/messages.json": "{}" },
          { default_locale: "en_US" }
        )
      )
    ).findings.length,
    0
  );
  // A file sitting directly in _locales is not a folder Thunderbird lists.
  assert.equal(
    (
      await defaultLocaleUnused.run(
        ctx({ "_locales/fr": "x", ...en }, { default_locale: "fr" })
      )
    ).findings.length,
    1
  ); // A value that is not a string is no locale name: Thunderbird cannot load it, even
  // where a folder spells what it would stringify to.
  assert.deepEqual(
    (
      await defaultLocaleUnused.run(ctx(en, { default_locale: ["en"] }))
    ).findings.map((f) => f.hint),
    ["not a locale name"]
  );
  // And the sibling counts folders the same way: a stray file in _locales is no locale,
  // so it asks for no default_locale.
  assert.equal(
    (
      await defaultLocaleMissing.run(
        ctx({ "_locales/README.txt": "notes" }, {})
      )
    ).findings.length,
    0
  );
});

// ---- addon-icon-missing ----
// No defined add-on icon (absent `icons`, empty/blank values, or a malformed
// non-object) gets one advisory with no location. A declared icon passes. Themes
// and dictionaries are exempt. An unparsed manifest.json is skipped.
test("addon-icon-missing flags an extension with no defined add-on icon", async () => {
  const ctx = (manifest) => ({ artifact: { manifest: manifestOf(manifest) } });
  const out = (
    await addonIconMissing.run(
      withManifest(ctx({ manifest_version: 3, name: "x" }))
    )
  ).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "manifest.json");
  assert.equal(out[0].loc, null);
  assert.equal(
    (
      await addonIconMissing.run(
        withManifest(ctx({ icons: { 16: "icon-16.png" } }))
      )
    ).findings.length,
    0
  );
  assert.equal(
    (await addonIconMissing.run(withManifest(ctx({ icons: {} })))).findings
      .length,
    1
  );
  assert.equal(
    (await addonIconMissing.run(withManifest(ctx({ icons: { 16: "  " } }))))
      .findings.length,
    1
  );
  assert.equal(
    (await addonIconMissing.run(withManifest(ctx({ icons: "icon.png" }))))
      .findings.length,
    1
  );
  assert.equal(
    (await addonIconMissing.run(withManifest(ctx({ theme: { colors: {} } }))))
      .findings.length,
    0
  );
  assert.equal(
    (
      await addonIconMissing.run(
        withManifest(ctx({ dictionaries: { en: "x.dic" } }))
      )
    ).findings.length,
    0
  );
  assert.equal(
    (
      await addonIconMissing.run(
        withManifest({ artifact: { manifest: noManifest() } })
      )
    ).findings.length,
    0
  );
});

// ---- unrecognized-manifest-key ----
// An unknown top-level key is flagged, but a key that names an experiment_apis
// entry is experiment-owned config the add-on reads - accepted, not flagged.
test("unrecognized-manifest-key accepts experiment-owned keys", async () => {
  const run = async (manifest) =>
    (
      await unrecognizedManifestKey.run(
        withManifest({
          artifact: {
            manifest: manifestOf(manifest),
            files: new Map([
              ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
            ]),
          },
          schema: { validManifestKeys: new Set(["name", "experiment_apis"]) },
        })
      )
    ).findings;
  const out = await run({
    name: "x",
    experiment_apis: { calendar_provider: {} },
    calendar_provider: { capabilities: {} }, // owned by the experiment
    bogusKey: 1, // genuinely unknown
  });
  const items = out.map((f) => f.item);
  assert.ok(!items.includes("calendar_provider")); // experiment-owned -> accepted
  assert.ok(items.includes("bogusKey")); // still flagged
});

// The other experiment-owned exemption: a key an experiment's bundled SCHEMA declares
// (a `manifest` namespace $extend of WebExtensionManifest). The schema PATH resolves
// against ctx.artifact.files - the built XPI for this `input: xpi` check, where the built
// path exists. That pairing is the point: as `input: source` the check would run over the
// readable source, where the built schema path is absent, so the exemption would silently
// return nothing and a legitimate experiment key (e.g. calendar_item_action) would be
// flagged.
test("unrecognized-manifest-key accepts a key declared by an experiment's bundled schema", async () => {
  const manifest = {
    name: "x",
    experiment_apis: { calendar: { schema: "experiments/cal/schema.json" } },
    calendar_item_action: { title: "Do" }, // declared by the schema below
    bogusKey: 1, // genuinely unknown
  };
  const schema = [
    {
      namespace: "manifest",
      types: [
        {
          $extend: "WebExtensionManifest",
          properties: { calendar_item_action: { type: "object" } },
        },
      ],
    },
  ];
  const out = (
    await unrecognizedManifestKey.run(
      withManifest({
        artifact: {
          manifest: manifestOf(manifest),
          files: new Map([
            ["manifest.json", Buffer.from(JSON.stringify(manifest, null, 2))],
            [
              "experiments/cal/schema.json",
              Buffer.from(JSON.stringify(schema)),
            ],
          ]),
        },
        schema: { validManifestKeys: new Set(["name", "experiment_apis"]) },
      })
    )
  ).findings;
  const items = out.map((f) => f.item);
  assert.ok(!items.includes("calendar_item_action")); // schema-declared -> accepted
  assert.ok(items.includes("bogusKey")); // still flagged
});

// ---- background-module ----
// A background script using static import/export needs the background declared
// "type": "module". Module syntax in a non-background file is ignored.
test("background-module flags module syntax without type: module", async () => {
  const n = async (code, background) =>
    (await backgroundModule.run(withManifest(jsCtx(code, { background }))))
      .findings.length;
  assert.equal(await n('import x from "./y.js";', { scripts: ["f.js"] }), 1);
  assert.equal(await n("export const a = 1;", { scripts: ["f.js"] }), 1);
  assert.equal(
    await n('import x from "./y.js";', { scripts: ["f.js"], type: "module" }),
    0
  );
  assert.equal(await n("console.log(1);", { scripts: ["f.js"] }), 0);
  assert.equal(
    await n('import x from "./y.js";', { scripts: ["other.js"] }),
    0
  );
});

// unrecognized-file-type: the backstop for the JS suffix list. reachability's
// manifest.json walk and <script> walk record any LIVE referenced packaged file of no kind
// fileKind knows (a file the browser loads but no check could classify). The check
// reports them. input: xpi. A helper builds a routed-to-the-artifact ctx with reachability
// inputs (files + shipped manifest.json + parsed sources).
// A real image and a real font, as their magic bytes name them: reachability tells media by
// what a file IS (src/util/files.js fileKind), so a stand-in string would be no image.
const PNG_BYTES = fs.readFileSync(
  path.join(ROOT, "tests", "addons", "experiment-core-code", "icon.png")
);
const WOFF2_BYTES = Buffer.concat([
  Buffer.from("wOF2"),
  Buffer.from([0, 1, 0, 0]),
  Buffer.alloc(40),
]);

const reachCtx = (files, manifest) => {
  const manifestText = JSON.stringify(manifest);
  const addon = {
    files: new Map(
      Object.entries({
        "manifest.json": manifestText,
        ...files,
      }).map(([k, v]) => [k, Buffer.from(v)])
    ),
    manifest: manifestOf(manifest, manifestText),
  };
  return withManifest({
    artifact: addon,
    jsSources: parsedSources(addon),
    mode: REVIEW_MODE.XPI,
    options: {},
  });
};
const urtFiles = async (ctx) =>
  (await unrecognizedFileType.run(withManifest(ctx))).findings
    .map((f) => f.file)
    .sort();

test("unrecognized-file-type flags a manifest-declared script with an unknown suffix", async () => {
  const ctx = reachCtx(
    { "bg.weird": "globalThis.x = 1;" },
    { manifest_version: 3, background: { scripts: ["bg.weird"] } }
  );
  assert.deepEqual(await urtFiles(ctx), ["bg.weird"]);
});

// The <script> walk classifies against JS_EXTENSIONS, not by fileKind: a <script src>
// loads its target AS CODE whatever the extension, so BOTH an unrecognized suffix (.weird)
// and a recognized-but-non-JS suffix (.txt executed as a script) are flagged - the latter is
// exactly the evasion of hiding JS behind a resource extension.
test("unrecognized-file-type flags a <script src> that is not JS (unknown OR recognized-non-JS)", async () => {
  const ctx = reachCtx(
    {
      "bg.js": "globalThis.x = 1;",
      "page.html":
        '<html><body><script src="logic.data"></script><script src="mod.txt"></script><script src="ok.js"></script></body></html>',
      "logic.data": "globalThis.y = 2;",
      "mod.txt": "export const b = 2;",
      "ok.js": "globalThis.z = 3;",
    },
    {
      manifest_version: 3,
      background: { scripts: ["bg.js"] },
      // page.html is a live entry point (an options page), so its <script src> runs.
      options_ui: { page: "page.html" },
    }
  );
  // logic.data + mod.txt flagged (loaded as code, not JS), but ok.js is JS, not flagged.
  assert.deepEqual(await urtFiles(ctx), ["logic.data", "mod.txt"]);
});

test("unrecognized-file-type does NOT flag recognized resource types", async () => {
  // Real bytes: an image or a font is told by its magic bytes, not by its name.
  const ctx = reachCtx(
    {
      "bg.js": "globalThis.x = 1;",
      "icon.png": PNG_BYTES,
      "_locales/en/messages.json": "{}",
      "font.woff2": WOFF2_BYTES,
    },
    {
      manifest_version: 3,
      default_locale: "en",
      background: { scripts: ["bg.js"] },
      icons: { 48: "icon.png" },
    }
  );
  assert.deepEqual(await urtFiles(ctx), []);
});

test("unrecognized-file-type does NOT flag a script in a DEAD (unreachable) page", async () => {
  // dead.html is referenced by nothing, so it never loads - its <script src> never runs.
  const ctx = reachCtx(
    {
      "bg.js": "globalThis.x = 1;",
      "dead.html": '<html><body><script src="x.data"></script></body></html>',
      "x.data": "globalThis.y = 2;",
    },
    { manifest_version: 3, background: { scripts: ["bg.js"] } }
  );
  assert.deepEqual(await urtFiles(ctx), []);
});

// ---- the early exit's registry half ----

// A check declares that it aborts the review by naming the REASON the report gives, so the
// two halves have to agree in both directions. A reference nothing defines would abort a
// review and then print a bullet with nothing in it - the report would say the submission
// could not be reviewed without saying why.
test("a check naming a reason the registry does not define is refused", async () => {
  const registry = loadRegistry();
  registry.doc["deterministic-phase"][0]["review-early-exit"] =
    "no-such-reason";
  assert.throws(
    () => checkEarlyExit(registry),
    /which `review-early-exit` does not define/
  );
});

// A sweep's hints are merged into the review unverified, and an aborted review verifies
// nothing - so a check that sweeps may not abort one, or one unaudited hint would settle the
// submission.
test("a check that sweeps and aborts the review is refused", async () => {
  const registry = loadRegistry();
  const sweeping = registry.allEntries().find((e) => e["sweep-instruction"]);
  const entry = Object.values(registry.doc)
    .filter(Array.isArray)
    .flat()
    .find((e) => e?.check === sweeping.check);
  entry["review-early-exit"] = "known-vulnerabilities";
  entry.severity = "error";
  assert.throws(
    () => checkEarlyExit(registry),
    new RegExp(`\`${sweeping.check}\` aborts the review and authors a sweep`)
  );
});

/** The doc entry of the first check authoring a sweep, so an edit reaches the load. */
function sweepingEntry(registry) {
  const sweeping = registry.allEntries().find((e) => e["sweep-instruction"]);
  return Object.values(registry.doc)
    .filter(Array.isArray)
    .flat()
    .find((e) => e?.check === sweeping.check);
}

// A late abort is decided after the sweeps and verify have run, so a check that sweeps may
// abort the review late, at error severity, for a reason the registry defines.
test("a check that sweeps and aborts the review late is accepted", async () => {
  const registry = loadRegistry();
  const entry = sweepingEntry(registry);
  entry["review-late-exit"] = "unreviewable-code";
  entry.severity = "error";
  checkEarlyExit(registry);
});

/** The doc entry of the check `id`, so an edit reaches the load. */
function docEntry(registry, id) {
  return Object.values(registry.doc)
    .filter(Array.isArray)
    .flat()
    .find((e) => e?.check === id);
}

// The checks whose abort a review of the XPI alone cures: the faults of the archive, its
// lock and its build. The one vulnerability check left out reports code the XPI ships.
test("review-downgrade marks the aborting checks of the archive and its build", async () => {
  const registry = loadRegistry();
  assert.deepEqual(
    registry
      .checkIds()
      .filter((id) => registry.downgrades(id))
      .sort(),
    [
      "build-fails",
      "build-lifecycle-hook",
      "build-not-reproduced",
      "build-not-reproduced-confirm",
      "build-registry-redirect",
      "build-reproduces-xpi",
      "build-review",
      "build-unsafe",
      "lock-foreign-source",
      "lockfile-injection",
      "sca-lock-file-invalid",
      "sca-lock-file-missing",
      "sca-lock-file-multiple",
      "sca-package-file-invalid",
      "sca-package-file-missing",
      "sca-xpi-fully-included-in-archive",
      "vendor-vulnerable-dev",
      "vendor-vulnerable-indirect-dev",
    ]
  );
  assert.equal(registry.downgrades("vendor-vulnerable-indirect"), false);
});

// The marker says what cures an abort, of a check reading the source archive: on a check
// that aborts nothing, or one reading only the XPI or the review target, it is refused.
test("review-downgrade is refused without an abort, and on input source or xpi", async () => {
  const saying = (text) => (err) => err.message.includes(text);
  const marked = (id, edit = () => {}) => {
    const registry = loadRegistry();
    const entry = docEntry(registry, id);
    entry["review-downgrade"] = true;
    edit(entry);
    return () => checkEarlyExit(registry);
  };
  assert.throws(
    marked("sca-dependencies-changed"),
    saying(
      "`sca-dependencies-changed` authors `review-downgrade` but aborts no review"
    )
  );
  assert.throws(
    marked("vendor-vulnerable"),
    saying("`vendor-vulnerable` authors `review-downgrade` on `input: source`")
  );
  assert.throws(
    marked("experiment-not-allowed"),
    saying(
      "`experiment-not-allowed` authors `review-downgrade` on `input: xpi`"
    )
  );
  // A late abort names a reason too, so the marker is accepted beside one.
  marked("vendor-vulnerable-indirect", (entry) => {
    delete entry["review-early-exit"];
    entry["review-late-exit"] = "known-vulnerabilities";
  })();
});

// The checks verify never audits: a person's decision, a fact from outside the add-on, a fact
// the build check already acted on (the review-unbuildable checks), an exact read the agent
// could only repeat, or a check that raises cases and never a finding. Each says why in a
// comment beside its `llm-verification: false`.
test("llm-verification is false only where verify has nothing to judge", () => {
  const registry = loadRegistry();
  assert.deepEqual(
    registry
      .checkIds()
      .filter((id) => !registry.verifiedByLlm(id))
      .sort(),
    [
      "addon-icon-missing",
      "background-module",
      "background-page-module",
      "banned-library",
      "build-fails",
      "build-lifecycle-hook",
      "build-not-reproduced",
      "build-not-reproduced-confirm",
      "build-registry-redirect",
      "build-reproduces-xpi",
      "build-review",
      "build-unsafe",
      "committed-build-artifact",
      "committed-node-modules",
      "csp-local-script-source",
      "csp-unsafe-eval",
      "csp-unsafe-inline",
      "debugger-statement",
      "default-locale-missing",
      "default-locale-unused",
      "experiment-manual-review",
      "experiment-missing-strict-max-version",
      "experiment-modified",
      "experiment-not-allowed",
      "experiment-overrides-api",
      "experiment-schema-invalid",
      "experiment-unknown-api",
      "find-lib-on-cdn",
      "forked-add-on-candidates",
      "icon-trademark-imitation",
      "locale-messages-invalid",
      "lock-foreign-source",
      "lockfile-injection",
      "manifest-invalid-json",
      "manifest-missing",
      "manifest-missing-key",
      "manifest-unknown-permission",
      "manifest-version-mismatch",
      "minimize-host-permissions",
      "missing-atn-description",
      "missing-atn-theme-description",
      "missing-english-atn-localization",
      "missing-library",
      "missing-payment-disclosure",
      "missing-vendor-file",
      "mistyped-manifest-value",
      "multiple-vendor-files",
      "native-messaging",
      "non-experiment-strict-max-version",
      "obfuscated-code",
      "remote-eval",
      "sca-dependencies-changed",
      "sca-invalid-symlink",
      "sca-lock-file-invalid",
      "sca-lock-file-missing",
      "sca-lock-file-multiple",
      "sca-not-needed",
      "sca-package-file-invalid",
      "sca-package-file-missing",
      "sca-xpi-declares-vendoring",
      "sca-xpi-fully-included-in-archive",
      "strict-min-version-api",
      "suitability-for-listing",
      "theme-experiment-missing-strict-max-version",
      "trademark-thunderbird-name",
      "trademark-violation",
      "unacceptable-listing-content",
      "unknown-api",
      "unpinned-vendor-source",
      "unpopular-source-dependency",
      "unrecognized-file-type",
      "unrecognized-manifest-key",
      "unreviewed-source",
      "unsupported-dependency",
      "untrusted-library",
      "untrusted-minified-library",
      "update-url",
      "vendor-ambiguous-source",
      "vendor-modified",
      "vendor-unparseable",
      "vendor-vuln-unknown",
      "vendor-vulnerable",
      "vendor-vulnerable-dev",
      "vendor-vulnerable-indirect",
      "vendor-vulnerable-indirect-dev",
      "vendored-remote-resources",
      "wasm-module",
      "wasm-runtime-code",
      "wasm-source-unreadable",
      "xpi-lock-file-invalid",
      "xpi-lock-file-missing",
    ]
  );
});

// Every check that runs answers llm-verification, as a boolean, and a by-hand entry, which
// raises no finding, answers nothing. A check verify does not audit sweeps nothing either:
// its swept hints would be reported unchecked.
test("llm-verification is required, boolean, and refused beside a sweep", () => {
  const saying = (text) => (err) => err.message.includes(text);
  const edited = (id, edit) => {
    const registry = loadRegistry();
    edit(docEntry(registry, id));
    return registry;
  };
  assert.throws(
    () =>
      assertEntries(
        edited("sync-xhr", (e) => delete e["llm-verification"]),
        "t.yaml"
      ),
    saying("authors no `llm-verification`")
  );
  assert.throws(
    () =>
      assertEntries(
        edited("sync-xhr", (e) => (e["llm-verification"] = "no")),
        "t.yaml"
      ),
    saying('a non-boolean `llm-verification` "no"')
  );
  assert.throws(
    () =>
      assertEntries(
        edited("testing-information", (e) => (e["llm-verification"] = true)),
        "t.yaml"
      ),
    saying("authors `llm-verification`")
  );
  // A verified check says what its findings claim, and an unverified one says nothing
  // nobody would read.
  const unsaid = edited("sync-xhr", (e) => {
    delete e["llm-verification-instruction"];
  });
  assert.throws(
    () => assertLlmVerification(unsaid, "t.yaml"),
    saying(
      "`sync-xhr` is verified by the agent but authors no `llm-verification-instruction`"
    )
  );
  const unread = edited("sync-xhr", (e) => (e["llm-verification"] = false));
  assert.throws(
    () => assertLlmVerification(unread, "t.yaml"),
    saying(
      "`sync-xhr` authors `llm-verification-instruction` but `llm-verification: false`"
    )
  );
  const swept = edited("sync-xhr", (e) => {
    e["llm-verification"] = false;
    delete e["llm-verification-instruction"];
  });
  assertEntries(swept, "t.yaml");
  assertLlmVerification(swept, "t.yaml");
  docEntry(swept, "sync-xhr")["sweep-instruction"] = "Find more.";
  assert.throws(
    () => assertLlmVerification(swept, "t.yaml"),
    saying(
      "`sync-xhr` authors a sweep instruction but `llm-verification: false`"
    )
  );
});

// The unbuildable marker describes an abort of the source archive as the downgrade marker
// does, so it is refused on the same terms.
test("review-unbuildable is refused without an abort, and on input source or xpi", () => {
  const saying = (text) => (err) => err.message.includes(text);
  const marked = (id) => {
    const registry = loadRegistry();
    docEntry(registry, id)["review-unbuildable"] = true;
    return () => checkEarlyExit(registry);
  };
  assert.throws(
    marked("sca-dependencies-changed"),
    saying(
      "`sca-dependencies-changed` authors `review-unbuildable` but aborts no review"
    )
  );
  assert.throws(
    marked("vendor-vulnerable"),
    saying(
      "`vendor-vulnerable` authors `review-unbuildable` on `input: source`"
    )
  );
  marked("build-fails")();
});

// An early abort verifies nothing, so a late finding reported before it would count
// unverified. Every check that aborts early therefore runs before every one that aborts late.
test("a check that aborts early may not follow one that aborts late", () => {
  const registry = loadRegistry();
  const entry = docEntry(registry, "banned-library");
  delete entry["review-late-exit"];
  entry["review-early-exit"] = "disallowed-library-versions";
  assert.throws(
    () => checkEarlyExit(registry),
    (err) =>
      err.message.includes(
        "`banned-library` aborts the review early but comes after " +
          "`sca-xpi-fully-included-in-archive`, which aborts it late"
      )
  );
});

// A late-exit check is held to the early exit's terms: one key, an error band, a defined
// reason.
test("a late exit with both keys, a non-error severity or an undefined reason is refused", async () => {
  const both = loadRegistry();
  const entry = both.doc["deterministic-phase"].find(
    (e) => e["review-early-exit"]
  );
  entry["review-late-exit"] = "unreviewable-code";
  assert.throws(
    () => checkEarlyExit(both),
    /authors both `review-early-exit` and `review-late-exit`/
  );

  const warning = loadRegistry();
  const warned = sweepingEntry(warning);
  warned["review-late-exit"] = "unreviewable-code";
  warned.severity = "warning";
  assert.throws(
    () => checkEarlyExit(warning),
    /aborts the review but is severity `warning`/
  );

  const undefinedReason = loadRegistry();
  const named = sweepingEntry(undefinedReason);
  named["review-late-exit"] = "no-such-reason";
  named.severity = "error";
  assert.throws(
    () => checkEarlyExit(undefinedReason),
    /which `review-early-exit` does not define/
  );
});

// The other direction: wording no report can reach, which is the same dead-prose failure
// a closed `prose-map` already refuses in the schema.
test("a reason no check names is refused", async () => {
  const registry = loadRegistry();
  registry.doc["review-early-exit"].reasons["nobody-names-me"] = "Orphaned";
  assert.throws(() => checkEarlyExit(registry), /which no check names/);
});

test("an early exit with no intro, no reasons, or an empty one is refused", async () => {
  const noIntro = loadRegistry();
  delete noIntro.doc["review-early-exit"].intro;
  assert.throws(() => checkEarlyExit(noIntro), /authors no `intro`/);

  const noReasons = loadRegistry();
  noReasons.doc["review-early-exit"].reasons = {};
  assert.throws(() => checkEarlyExit(noReasons), /authors no `reasons`/);

  const blank = loadRegistry();
  blank.doc["review-early-exit"].reasons["known-vulnerabilities"] = "";
  assert.throws(() => checkEarlyExit(blank), /is not prose/);

  const gone = loadRegistry();
  delete gone.doc["review-early-exit"];
  // GONE is presence, asked once of a whole registry - the shape pass says nothing about a
  // section nobody authored, because a partial registry is a fragment on purpose.
  assert.throws(
    () => assertRequiredSections(gone.doc, "t.yaml"),
    /the section "review-early-exit" is missing/
  );
  // Present but not a mapping IS its shape's answer.
  const unusable = loadRegistry();
  unusable.doc["review-early-exit"] = [];
  assert.throws(
    () => checkEarlyExit(unusable),
    /authors no `review-early-exit` section/
  );
});

// A manual-checks entry emits no finding, and an early exit is triggered by one - so a
// reason declared there would name a halt nothing can ever reach.
test("a manual-checks entry may not declare an early exit", async () => {
  const tmp = path.join(os.tmpdir(), `early-exit-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "manual-checks:\n- title: By hand\n  severity: error\n  check: by-hand\n" +
      "  instructions: Do it.\n  response: Please do it.\n" +
      "  review-early-exit: known-vulnerabilities\n"
  );
  try {
    assert.throws(
      () => loadRegistry(tmp),
      /`review-early-exit`, which only a check that RUNS can carry/
    );
  } finally {
    fs.rmSync(tmp);
  }
});

// It names the reason the report looks up, so a non-string is a lookup that cannot happen.
test("a non-string early-exit reference is refused", async () => {
  const tmp = path.join(os.tmpdir(), `early-exit-bad-${process.pid}.yaml`);
  fs.writeFileSync(
    tmp,
    "deterministic-phase:\n- title: Bogus\n  severity: error\n  input: source\n" +
      "  check: sync-xhr\n  review-early-exit: true\n  response: x\n"
  );
  try {
    assert.throws(
      () => loadRegistry(tmp),
      /missing or empty `review-early-exit`/
    );
  } finally {
    fs.rmSync(tmp);
  }
});

// A halt is triggered by a finding reported at ERROR, and that is decided once the review
// is final. A check whose band cannot reach error on its own would make the answer depend
// on WHEN it is asked - the loop asks before holds are settled - so the question block
// could be put to a reviewer, answered, and then a report declare itself incomplete.
test("a check that cannot reach error on its own may not abort the review", async () => {
  for (const [id, band] of [
    ["native-messaging", "hold-or-error"],
    ["unused-files", "warning"],
    ["unsafe-html", "info"],
  ]) {
    const registry = loadRegistry();
    for (const entry of registry.doc["deterministic-phase"]) {
      if (entry.check === id) {
        entry["review-early-exit"] = "known-vulnerabilities";
      }
    }
    assert.throws(
      () => checkEarlyExit(registry),
      new RegExp(`aborts the review but is severity \`${band}\``),
      `${id} (${band}) should not be allowed to abort the review`
    );
  }
});

// The rule that replaced the deleted `file === "manifest.json"` crossover, enforced over
// every check instead of trusted per check.
// Nobody may spell the shipped manifest.json's path. It is the one file whose
// authoritative copy is fixed regardless of route - always the built XPI's - while a
// source archive holds a DIFFERENT file of the same name, a pre-build template. So an
// artifact refuses to mint a locus in it, and the record is the only way in. That refusal
// is the contract. This asserts it fires rather than re-reading the source for the shape
// it forbids.
test("an artifact refuses to point into the shipped manifest.json", async () => {
  const xpi = addonOf({ "manifest.json": "{}" }, ARTIFACT_XPI);
  const sca = addonOf({ "manifest.json": "{}" }, ARTIFACT_SCA);
  for (const holder of [xpi, sca]) {
    assert.throws(
      () => holder.at("manifest.json"),
      /the shipped declaration is the record's to point into/
    );
    assert.throws(() => holder.at("manifest.json", { line: 2 }), {
      class: ERROR_CLASS.WIRING,
    });
  }
  // Every other file in the artifact is the artifact's to name, including one whose path
  // merely ends in it - the refusal is about the add-on's own manifest.json, at its root.
  assert.equal(xpi.at("sub/manifest.json").file, "sub/manifest.json");
  assert.equal(xpi.at("background.js").artifact, ARTIFACT_XPI);
});

// One check, two artifacts, in one run. missing-permission is where that matters: in a
// source review the API call is in the readable source and the permission a manifest.json
// key needs is in the shipped declaration, so it mints from two holders - its own routed
// artifact, and the record. Neither answer is derived from the route, which names one.
test("a check reporting into two artifacts names each from its holder", async () => {
  const manifest = {
    manifest_version: 2,
    compose_scripts: [{ js: ["compose.js"] }],
    permissions: [],
    background: { scripts: ["bg.js"] },
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  const src = "messenger.messages.get(1);";
  const source = {
    ...addonOf(
      { "manifest.json": manifestText, "bg.js": src, "compose.js": "" },
      ARTIFACT_SCA
    ),
    manifest: manifestOf(manifest, manifestText),
  };
  const check = await loadedCheck("missing-permission");
  const out = await runOneCheck(
    withManifest({
      schema,
      artifact: source,
      apiUsages: [{ file: "bg.js", usages: parseApiUsage(src).usages }],
      mode: REVIEW_MODE.SCA,
      options: {},
    }),
    check,
    "[1/1]"
  );
  const by = Object.fromEntries(out.findings.map((f) => [f.item, f]));
  // The call site: minted from the artifact this check was routed to.
  assert.equal(by.messagesRead.file, "bg.js");
  assert.equal(by.messagesRead.artifact, ARTIFACT_SCA);
  // The manifest key: minted by the record, and the SCA ctx does not overrule it.
  assert.equal(by.compose.file, "manifest.json");
  assert.equal(by.compose.artifact, ARTIFACT_XPI);
});

// A note is the first place a check's locus is seen, and every way of malforming one
// renders as something plausible - a blank site, a bare ":4", a number where a path goes.
// So the shape is refused at the door rather than rendered, and refused PAST the try that
// makes a feed note non-fatal: a wrong locus is a broken contract, not a cosmetic problem.
// ONE guard for all three producers, so a finding cannot be held to a looser shape than the
// feed line printed beside it - which is how a path of `42` was once refused on the line and
// accepted into the report.
test("a locus must be one a holder minted, whoever is building it", async () => {
  for (const bad of [
    null,
    undefined,
    42,
    "a.js", // the bare path that used to be accepted beside a locus
    ["a.js"],
    {},
    { file: "a.js", loc: null }, // no artifact
    { file: "a.js", loc: null, artifact: null },
    { file: "a.js", loc: null, artifact: "source" }, // a route, not an artifact
    { file: "", loc: null, artifact: ARTIFACT_XPI },
    { file: 42, loc: null, artifact: ARTIFACT_XPI },
  ]) {
    assert.throws(
      () => assertLocus(bad, "probe"),
      /needs a locus minted by whatever holds the file/,
      `expected ${JSON.stringify(bad)} to be refused`
    );
    // WIRING, so it exits 2.
    assert.throws(() => assertLocus(bad, "probe"), {
      class: ERROR_CLASS.WIRING,
    });
  }
  // What a holder mints, in both artifacts and with or without a file.
  const xpi = addonOf({ "a.js": "1;" }, ARTIFACT_XPI);
  const sca = addonOf({ "a.js": "1;" }, ARTIFACT_SCA);
  for (const good of [
    xpi.at("a.js", { line: 1 }),
    xpi.at("a.js"),
    xpi.at(), // no file: the locus is the artifact itself
    sca.at("a.js"),
  ]) {
    assertLocus(good, "probe");
  }
});

// `input: all` says what a check READS, never what its finding is ABOUT. This one reads
// the XPI and the archive to answer one question, and what it accuses is the archive:
// its own response asks for the build output to be removed from there, and the XPI is
// only the comparand. So it mints from ctx.sca - and the artifact is the reason the
// settling reader is handed the archive's tree, which a null would have withheld.
test("the cross-artifact check names the side it accuses, not neither", async () => {
  const check = await loadedCheck("sca-xpi-fully-included-in-archive");
  const shipped = { "manifest.json": "{}", "bg.js": "1;\n" };
  const out = await runOneCheck(
    {
      xpi: { artifact: addonOf(shipped, ARTIFACT_XPI) },
      sca: {
        artifact: addonOf({ ...shipped, "src/bg.ts": "1;\n" }, ARTIFACT_SCA),
      },
      options: {},
    },
    check,
    "[1/1]"
  );
  assert.equal(out.findings.length, 1, "every shipped byte is in the archive");
  // No file - every shipped file is the subject - but the artifact is answered.
  assert.equal(out.findings[0].file, null);
  assert.equal(out.findings[0].artifact, ARTIFACT_SCA);
});

// A by-hand reminder is settled outside the submitted files - by reading the add-on's
// listing page, or by installing it and using it - so it declares `input: none` and its
// subject is neither artifact. That is what leaves it with no tree in the hand-back,
// which is the answer rather than a gap: an XPI root would point a reader at a package
// that cannot settle a question about a listing.
test("a by-hand reminder's subject is neither artifact", async () => {
  const registry = loadRegistry();
  const items = registry.manualChecks({ sca: false });
  assert.ok(items.length > 0);
  for (const m of items) {
    assert.equal(m.artifact, ARTIFACT_NONE, m.ruleId);
    assert.equal(m.file, null, m.ruleId);
  }
  // And nothing resolves a tree for it, with both roots on offer.
  const entry = entriesFor(
    [
      {
        index: 1,
        ...items[0],
        settleVerbs: ["cleared"],
        answers: [{ label: "Clear", description: "" }],
      },
    ],
    { answer: "verdict" },
    { XPI: "/tmp/xpi", SCA: "/tmp/sca" }
  )[0];
  assert.equal(entry.root, undefined);
  assert.equal(entry.file, undefined);
});

// Recovering the ctx a rule ran on is only meaningful for a rule that RAN. A by-hand
// entry declares `input: none`, which no sibling answers - and an undefined ctx would be
// read downstream as an artifact with no files rather than as a question with no answer.
test("ctxForRule refuses an id that never ran", async () => {
  assert.throws(
    () =>
      ctxForRule(loadRegistry(), "testing-information", {
        source: {},
        xpi: {},
      }),
    /only a check that RAN has a ctx to recover/
  );
});

// ---- files Thunderbird reads at install and refuses the add-on over ----

// Every _locales directory needs a messages.json Thunderbird can read: one with none at all
// (an empty directory, which only the walk's directory record shows) and one it cannot
// parse are each reported at their messages.json, with which it was as the hint.
test("locale-messages-invalid reports a missing and an unreadable messages.json", async () => {
  const ctx = withManifest({
    artifact: {
      ...addonOf({
        "_locales/en/messages.json": '// strings\n{"a": {"message": "A"}}',
        "_locales/de/messages.json": '{"a": {"message": "A"},}',
      }),
      directories: ["_locales", "_locales/de", "_locales/en", "_locales/fr"],
    },
  });
  assert.deepEqual(
    (await localeMessagesInvalid.run(ctx)).findings.map((f) => [
      f.file,
      f.hint,
    ]),
    [
      ["_locales/de/messages.json", "cannot be read"],
      ["_locales/fr/messages.json", "missing"],
    ]
  );
});

// Messages data is what Thunderbird accepts as a locale: an object of entries, each an
// object with a string `message`. And it reads one folder per locale, `_` read as `-`, so
// where en_US is fine a broken en-US beside it is not reported.
test("locale-messages-invalid checks the messages shape, one folder per locale", async () => {
  const ctx = withManifest({
    artifact: addonOf({
      "_locales/en_US/messages.json": '{"a": {"message": "A"}}',
      "_locales/en-US/messages.json": '{"a": {"message": "A"},}',
      "_locales/de/messages.json": "[]",
      "_locales/fr/messages.json": '{"a": {"description": "no message"}}',
      "_locales/it/messages.json": '{"a": "plain text"}',
    }),
  });
  assert.deepEqual(
    (await localeMessagesInvalid.run(ctx)).findings.map((f) => [
      f.file,
      f.hint,
    ]),
    [
      ["_locales/de/messages.json", "not messages data"],
      ["_locales/fr/messages.json", "not messages data"],
      ["_locales/it/messages.json", "not messages data"],
    ]
  );
});

// A loader argument that names no file is not a missing one: getURL("") is the common way
// to ask for the add-on's base URL, and a bare fragment stays on the current page. Both
// would otherwise reach the file lookup and be rejected as files the XPI does not bundle.
test("bundled-files ignores an empty or fragment-only loader argument", async () => {
  for (const code of [
    'browser.runtime.getURL("");',
    'browser.tabs.create({ url: "#top" });',
  ]) {
    const manifest = {
      manifest_version: 3,
      background: { scripts: ["bg.js"] },
    };
    const ctx = withManifest({
      artifact: {
        files: new Map([["bg.js", Buffer.from(code)]]),
        manifest: manifestOf(manifest),
      },
      schema,
      jsSources: parsed([{ file: "bg.js", code, lineOffset: 0 }], { schema }),
    });
    assert.deepEqual((await bundledFiles.run(ctx)).findings, [], code);
  }
});

// A loader path naming a packaged FOLDER is not a missing file: getURL("images/") is the
// add-on's base URL for the files under it (issue #6). A folder exists when a packaged file
// sits under it, so a folder nothing ships under is still reported.
test("bundled-files accepts a loader path naming a packaged folder", async () => {
  const findingsFor = async (code, more = []) => {
    const manifest = {
      manifest_version: 3,
      background: { scripts: ["bg.js"] },
    };
    const ctx = withManifest({
      artifact: {
        files: new Map([
          ["bg.js", Buffer.from(code)],
          ["images/a.png", Buffer.from("PNG")],
          ...more,
        ]),
        manifest: manifestOf(manifest),
      },
      schema,
      jsSources: parsed([{ file: "bg.js", code, lineOffset: 0 }], { schema }),
    });
    return (await bundledFiles.run(ctx)).findings.map((f) => f.item);
  };
  for (const code of [
    'browser.runtime.getURL("images/");',
    'browser.runtime.getURL("images");',
    'browser.runtime.getURL("/images/");',
  ]) {
    assert.deepEqual(await findingsFor(code), [], code);
  }
  assert.deepEqual(
    await findingsFor('browser.tabs.create({ url: "pages/" });', [
      ["pages/p.html", Buffer.from("<p>")],
    ]),
    [],
    "a page-relative folder"
  );
  assert.deepEqual(await findingsFor('browser.runtime.getURL("missing/");'), [
    "missing/",
  ]);
});

// An exposed resource named only by dead code is needless exposure only while nothing live
// can build a path to it. A live dynamic loader might, so the file goes to a reviewer
// instead of being reported as plainly unloaded.
test("minimize-WAR escalates a dead-code resource when a live dynamic loader exists", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["https://example.com/*"] }],
    web_accessible_resources: [
      { resources: ["res.png"], matches: ["https://example.com/*"] },
    ],
  };
  const addon = {
    files: new Map(
      Object.entries({
        "cs.js": 'const p = "x";\nbrowser.runtime.getURL(p);',
        "dead.html": '<img src="res.png">',
        "res.png": "",
      }).map(([k, v]) => [k, Buffer.from(v)])
    ),
    manifest: manifestOf(manifest),
  };
  const out = await minimizeWar.run(
    withManifest({ artifact: addon, jsSources: parsedSources(addon) })
  );
  assert.deepEqual(
    out.escalations.map((e) => e.item),
    ["res.png"]
  );
  assert.ok(!out.findings.some((f) => f.item === "res.png"));
});

// A resource a content script loads is the exposure doing its job: it is settled, so it is
// neither reported nor put to a reviewer, even though live code names it.
test("minimize-WAR leaves a resource a web context loads alone", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["https://example.com/*"] }],
    web_accessible_resources: [
      { resources: ["used.png"], matches: ["https://example.com/*"] },
    ],
  };
  const addon = {
    files: new Map(
      Object.entries({
        "cs.js": 'browser.runtime.getURL("used.png");',
        "used.png": "",
      }).map(([k, v]) => [k, Buffer.from(v)])
    ),
    manifest: manifestOf(manifest),
  };
  const out = await minimizeWar.run(
    withManifest({ artifact: addon, jsSources: parsedSources(addon) })
  );
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.escalations, []);
});

// A library's own HTML writes are not the developer's: unsafe-html reads the same
// non-authored set every content check skips, and reports only the authored file.
test("unsafe-html skips a non-authored file", async () => {
  const code = "el.innerHTML = s;";
  const ctx = withManifest({
    artifact: {
      files: new Map(),
      bundled: { classified: [], nonAuthored: new Set(["lib.js"]) },
    },
    jsSources: parsed([
      { file: "lib.js", code, lineOffset: 0 },
      { file: "app.js", code, lineOffset: 0 },
    ]),
  });
  assert.deepEqual(
    (await unsafeHtml.run(ctx)).findings.map((f) => f.file),
    ["app.js"]
  );
});

// A declared Experiment schema that is packaged but unreadable is reported once, at the
// file, however many entries name it. One that is not packaged is bundled-files' finding.
test("experiment-schema-invalid reports a packaged schema Thunderbird cannot read", async () => {
  const ctx = withManifest({
    artifact: {
      ...addonOf({
        "api/broken.json": '[{"namespace": "x"},]',
        "api/fine.json": '// header\n[{"namespace": "y"}]',
        "api/other.json": "[{,}]",
      }),
      manifest: manifestOf({
        manifest_version: 2,
        name: "x",
        version: "1",
        experiment_apis: {
          one: { schema: "./api/broken.json" },
          two: { schema: "api/broken.json" },
          three: { schema: "api/fine.json" },
          four: { schema: "api/not-packaged.json" },
          five: { schema: "api/sub/../other.json" },
        },
      }),
    },
  });
  assert.deepEqual(
    (await experimentSchemaInvalid.run(ctx)).findings.map((f) => f.file),
    ["api/broken.json", "api/other.json"]
  );
});

// An aborting check stops the review (runChecks breaks after it): an ERROR from a check that
// names an early-exit reason. A warning from that check, an error from a check that aborts
// late, or one from a check with no reason, lets the review go on.
test("abortsReview: only an error from a check naming an early-exit reason stops the review", () => {
  const registry = loadRegistry();
  const aborting = "lockfile-injection";
  const late = "vendor-vulnerable";
  const plain = "sync-xhr";
  assert.ok(registry.earlyExitFor(aborting));
  assert.ok(!registry.earlyExitFor(late) && registry.lateExitFor(late));
  assert.ok(!registry.earlyExitFor(plain));
  const at = (severity) => [{ ruleId: "x", severity }];
  assert.equal(abortsReview(registry, aborting, at(SEVERITY.ERROR)), true);
  assert.equal(abortsReview(registry, aborting, at(SEVERITY.WARNING)), false);
  assert.equal(abortsReview(registry, aborting, []), false);
  assert.equal(abortsReview(registry, late, at(SEVERITY.ERROR)), false);
  assert.equal(abortsReview(registry, plain, at(SEVERITY.ERROR)), false);
});

// The checks that say no build can be made from the source: with one of their findings
// standing, the review asks nobody to build it. Pinned, so a check joining or leaving the
// set is a decision made here.
test("review-unbuildable marks exactly the package.json, lock, lock-source and dependency checks", () => {
  const registry = loadRegistry();
  assert.deepEqual(
    registry
      .checkIds()
      .filter((id) => registry.unbuildable(id))
      .sort(),
    [
      "lock-foreign-source",
      "sca-lock-file-invalid",
      "sca-lock-file-missing",
      "sca-lock-file-multiple",
      "sca-package-file-invalid",
      "sca-package-file-missing",
      "unpopular-source-dependency",
    ]
  );
});

// The checks a build relies on: with any of them switched off, the review builds nothing
// itself. Pinned, so a check joining or leaving the set is a decision made here.
test("build-guard marks exactly the checks a build relies on", () => {
  assert.deepEqual(loadRegistry().buildGuardIds().sort(), [
    "build-registry-redirect",
    "lock-foreign-source",
    "lockfile-injection",
    "vendor-vulnerable",
    "vendor-vulnerable-dev",
    "vendor-vulnerable-indirect",
    "vendor-vulnerable-indirect-dev",
  ]);
});

// Each add-on on ATN whose name the submission's contains is a case of its own, named as its
// item with its slug, so the agent clears or asks about each one alone. The case names the reviewed
// artifact, so its entry carries that root. A candidate whose name is one the submission
// states, in its manifest.json or its listing, carries the hint "same name", which the agent
// always asks about. No candidate, or no catalog, is no case.
test("forked-add-on-candidates raises one case per candidate, naming it", () => {
  const runFork = (forkCandidates, listing = null) => {
    const out = forkedCandidates.run(
      withManifest({
        artifact: {
          manifest: manifestOf({ name: "Emoji" }),
          files: new Map(),
        },
        forkCandidates,
        listing,
      })
    );
    return {
      findings: out.findings,
      cases: out.escalations.map((e) => [e.file, e.artifact, e.item, e.hint]),
    };
  };
  // Two add-ons on ATN sharing the submission's name are two cases, told apart by the slug.
  assert.deepEqual(
    runFork([
      { name: "EMOJI", slug: "emoji-sav" },
      { name: "Emoji", slug: "emojiaddin" },
      { name: "Owl for Exchange", slug: "owl" },
    ]),
    {
      findings: [],
      cases: [
        [null, ARTIFACT_XPI, "EMOJI (slug: emoji-sav)", "same name"],
        [null, ARTIFACT_XPI, "Emoji (slug: emojiaddin)", "same name"],
        [null, ARTIFACT_XPI, "Owl for Exchange (slug: owl)", undefined],
      ],
    }
  );
  assert.deepEqual(
    runFork([{ name: "Owl for Exchange", slug: "owl" }], {
      names: ["Owl for Exchange"],
    }).cases,
    [[null, ARTIFACT_XPI, "Owl for Exchange (slug: owl)", "same name"]]
  );
  assert.deepEqual(runFork([]), { findings: [], cases: [] });
  assert.deepEqual(runFork(null), { findings: [], cases: [] });
});
