// Unit tests for the reference-graph / reachability layer and the two checks
// built on it (unused-files, minimize-web-accessible-resources).

import { test } from "node:test";
import { VERDICT, REVIEW_MODE } from "../../src/lib/enum.js";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildReachability } from "../../src/lib/reachability.js";
import { ARTIFACT_SCA, ARTIFACT_XPI } from "../../src/lib/artifacts.js";
import { manifestStringRefs } from "../../src/lib/manifest-refs.js";
import { collectJsSources } from "../../src/addon/sources.js";
import { loadSchemaFiles } from "../../src/schema/load.js";
import { buildSchemaIndex } from "../../src/schema/index.js";
import unusedFiles from "../../src/checks/rules/unused-files.js";
import minimizeWar from "../../src/checks/rules/minimize-web-accessible-resources.js";
import { loaderTrace } from "../../src/lib/util.js";
import { withManifest, parsedSources, manifestOf } from "./manifest-ctx.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureSchema = buildSchemaIndex(
  loadSchemaFiles(path.join(here, "..", "schema-fixture"))
);

// Build a review ctx from a {path: content} map + manifest.json object. The schema goes in HERE,
// not onto the ctx afterwards: the extraction pass type-walks the schema-derived loaders
// against it, and a check only ever reads what the pass already extracted.
function ctxFrom(files, manifest, schema, kind) {
  const addon = {
    // Which artifact this is, as the loader names it (src/lib/artifacts.js).
    ...(kind ? { kind } : {}),
    files: new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])),
    manifest: manifestOf(manifest, files["manifest.json"]),
  };
  return withManifest({
    artifact: addon,
    jsSources: parsedSources(addon, { schema }),
    schema,
  });
}

// The graph follows manifest.json seeds, JS imports/getURL, and HTML/CSS references
// (resolved relative to the referencing file). An unreferenced file is not
// reachable.
test("reachability follows manifest + import + getURL + HTML/CSS edges", async () => {
  const manifest = {
    manifest_version: 3,
    background: { scripts: ["bg.js"] },
    icons: { 16: "icons/a.png" },
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `import "./lib/util.js";\nbrowser.runtime.getURL("page.html");`,
    "lib/util.js": `export const x = 1;`,
    "page.html": `<link rel="stylesheet" href="style.css"><img src="img/p.png">`,
    "style.css": `@import "base.css"; .a{background:url(bg.png)}`,
    "base.css": ``,
    "bg.png": "",
    "img/p.png": "",
    "icons/a.png": "",
    "orphan.js": `console.log(1);`,
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  for (const f of [
    "bg.js",
    "lib/util.js",
    "page.html",
    "style.css",
    "base.css",
    "bg.png",
    "img/p.png",
    "icons/a.png",
  ]) {
    assert.ok(reach.reachable.has(f), `${f} should be reachable`);
  }
  assert.ok(!reach.reachable.has("orphan.js"));
  assert.equal(reach.hasDynamicLoaders, false);
});

// manifestStringRefs is the seed source: it collects EVERY string in the manifest.json
// (so any file-reference key, declared or future, becomes a seed), but skips the
// experiment_apis subtree - whose schema/script paths are privileged experiment
// implementation that must never seed the WebExtension tree.
test("manifestStringRefs collects manifest strings but skips experiment_apis", async () => {
  const strings = manifestStringRefs({
    manifest_version: 3,
    background: { scripts: ["bg.js"] },
    message_display_scripts: [{ js: ["content.js"], css: ["a.css"] }],
    experiment_apis: {
      wl: { schema: "exp/schema.json", parent: { script: "exp/impl.js" } },
    },
  });
  assert.ok(strings.includes("bg.js"));
  assert.ok(strings.includes("content.js"));
  assert.ok(strings.includes("a.css"));
  // The experiment_apis subtree is skipped entirely.
  assert.ok(!strings.includes("exp/schema.json"));
  assert.ok(!strings.includes("exp/impl.js"));
});

// A file declared under a manifest.json key the seeder does not special-case
// (message_display_scripts, a Thunderbird key) is still reachable: the generic
// walk seeds every manifest.json string that resolves to a packaged file, so there is
// no per-key list to fall out of date.
test("reachability seeds a message_display_scripts file (no per-key list)", async () => {
  const manifest = {
    manifest_version: 3,
    background: { scripts: ["bg.js"] },
    message_display_scripts: [{ js: ["content.js"], css: ["style.css"] }],
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "content.js": `console.log(2);`,
    "style.css": `body{}`,
    "orphan.js": `console.log(3);`,
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  assert.ok(reach.reachable.has("content.js"));
  assert.ok(reach.reachable.has("style.css"));
  assert.ok(!reach.reachable.has("orphan.js"));
});

// webReachable is seeded from content scripts only. A WAR resource a content
// script getURLs is web-reachable, an exposed-but-unloaded one is not. A narrow
// resource glob seeds general reachability. An over-broad "*" does not.
test("webReachable from content scripts, and WAR globs expand", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["*://*/*"] }],
    web_accessible_resources: [
      { resources: ["res/*.png", "*"], matches: ["<all_urls>"] },
    ],
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "cs.js": `browser.runtime.getURL("res/used.png");`,
    "res/used.png": "",
    "res/unused.png": "",
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  assert.ok(reach.webReachable.has("cs.js"));
  assert.ok(reach.webReachable.has("res/used.png"));
  assert.ok(!reach.webReachable.has("res/unused.png"));
  // The narrow "res/*.png" glob seeds both into general reachability.
  assert.ok(reach.reachable.has("res/unused.png"));
});

// pureWebExtensionReachable: the positive WebExtension tree core-symbol gates on -
// reachable from a WebExtension entry over ordinary edges, never crossing into an
// Experiment API. The experiment implementation files are excluded. A plain `.html`
// parameter to an Experiment API (a content page) IS folded in, while an `.xhtml`/`.js`
// parameter (privileged) is not. Dead code is excluded too.
test("pureWebExtensionReachable: webext tree + .html experiment params only", async () => {
  const manifest = {
    manifest_version: 2,
    background: { scripts: ["bg.js"] },
    experiment_apis: {
      wl: { schema: "exp/schema.json", parent: { script: "exp/impl.js" } },
    },
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js":
      `import "./helper.js";\n` +
      `messenger.wl.openPage("ui/page.html");\n` +
      `messenger.wl.registerWindow("win.xhtml", "overlay.js");`,
    "helper.js": `export const x = 1;`,
    "ui/page.html": `<script src="page.js"></script>`,
    "ui/page.js": `messenger.runtime.getURL("x");`,
    "win.xhtml": ``,
    "overlay.js": `console.log(1);`,
    "exp/impl.js": `var { X } = ChromeUtils.importESModule("resource://e/mod.sys.mjs");`,
    "exp/schema.json": "[]",
    "dead.js": `console.log(1);`,
  };
  const pure = (await buildReachability(ctxFrom(files, manifest)))
    .pureWebExtensionReachable;
  // WebExtension entry + its ordinary import.
  assert.ok(pure.has("bg.js"));
  assert.ok(pure.has("helper.js"));
  // A plain .html experiment param and its standard closure are folded in.
  assert.ok(pure.has("ui/page.html"));
  assert.ok(pure.has("ui/page.js"));
  // An .xhtml / .js experiment param is privileged -> excluded.
  assert.ok(!pure.has("win.xhtml"));
  assert.ok(!pure.has("overlay.js"));
  // Experiment implementation files and dead code are excluded.
  assert.ok(!pure.has("exp/impl.js"));
  assert.ok(!pure.has("dead.js"));
});

// SCA mode: there is no usable reachability tree over the readable source - the
// manifest.json's BUILT entry points (from the XPI) don't exist in the source layout,
// so the closure would be empty and every WebExtension code check would review
// nothing. Instead the whole source view is WebExtension code - and it is already only
// that, because the archive partition gave the Experiment implementation its own view.
test("SCA mode: pureWebExtensionReachable is every file the source view holds", async () => {
  // A built entry the readable source layout does not contain (the SCA mismatch).
  const manifest = {
    manifest_version: 3,
    background: { scripts: ["background.js"] },
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "helper.js": `browser.runtime.id;`, // a non-entry source file
    "experiments/exp.js": `ChromeUtils.import("x");`, // privileged experiment code
  };

  // XPI mode (default): the built entry resolves to nothing in this tree, so a
  // non-entry source file is NOT reviewed - this is exactly the under-review the
  // SCA branch fixes.
  const xpi = await buildReachability(ctxFrom(files, manifest));
  assert.ok(!xpi.pureWebExtensionReachable.has("helper.js"));

  // SCA mode, no exp folder: every source file is WebExtension code (incl. the
  // experiment subtree - the deferred false-positive case).
  const sca = await buildReachability({
    ...ctxFrom(files, manifest, undefined, ARTIFACT_SCA),
    mode: REVIEW_MODE.SCA,
  });
  assert.ok(sca.pureWebExtensionReachable.has("helper.js"));
  assert.ok(sca.pureWebExtensionReachable.has("experiments/exp.js"));

  // The Experiment subtree is not excluded HERE: the archive partition already gave it its
  // own view, so the source view this reads never holds it (src/addon/load.js scaViews).
  // What this module answers is only "every file the source view has" - which is why a
  // view WITHOUT the Experiment leaves nothing of it to find, in any layout.
  const files2 = Object.fromEntries(
    Object.entries(files).filter(([f]) => !f.startsWith("experiments/"))
  );
  const scaExp = await buildReachability({
    ...ctxFrom(files2, manifest, undefined, ARTIFACT_SCA),
    mode: REVIEW_MODE.SCA,
  });
  assert.ok(scaExp.pureWebExtensionReachable.has("helper.js"));
  assert.ok(!scaExp.pureWebExtensionReachable.has("experiments/exp.js"));

  // The built XPI is not the source archive: it uses the closure branch like an XPI
  // review (its entry points resolve against its own files), so the all-source fallback
  // does NOT apply - a non-entry file is not swept in.
  const shipped = await buildReachability({
    ...ctxFrom(files, manifest, undefined, ARTIFACT_XPI),
    mode: REVIEW_MODE.SCA,
  });
  assert.ok(!shipped.pureWebExtensionReachable.has("helper.js"));
});

// SCA: the reachable / webReachable / isLive views (what minimize-WAR and
// bundled-files read) describe whatever ctx.artifact is. Those checks are `input: xpi`,
// so the orchestrator routes them to a context whose addon is the built XPI
// (buildXpiCtx' xpiCtx). Over it a resource the XPI's own content script loads is
// web-reachable even when the source's pre-build layout would not show it.
test("SCA: reachability over the built XPI describes the XPI", async () => {
  const xpiManifest = {
    manifest_version: 3,
    content_scripts: [{ matches: ["*://*/*"], js: ["content.js"] }],
    web_accessible_resources: [
      { resources: ["injected.js"], matches: ["*://*/*"] },
    ],
  };
  const mk = (obj) =>
    new Map(Object.entries(obj).map(([k, v]) => [k, Buffer.from(v)]));
  // The built XPI: its content script (the manifest.json entry) loads injected.js.
  const xpiText = JSON.stringify(xpiManifest);
  const xpi = {
    files: mk({
      "manifest.json": xpiText,
      "content.js": `browser.runtime.getURL("injected.js");`,
      "injected.js": ``,
    }),
    manifest: manifestOf(xpiManifest, xpiText),
  };
  const reach = await buildReachability(
    withManifest({
      artifact: xpi,
      jsSources: parsedSources(xpi),
      mode: REVIEW_MODE.SCA,
    })
  );
  assert.ok(reach.webReachable.has("injected.js"));
  assert.ok(reach.isLive("content.js"));
});

// A non-literal getURL sets hasDynamicLoaders. The basename safety net finds a
// string reference the structured parsers missed.
test("dynamic loaders set the flag, and mentionsOf finds bare-name references", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `const p = "helper.js";\nbrowser.runtime.getURL(p);`,
    "helper.js": `console.log(1);`,
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  assert.equal(reach.hasDynamicLoaders, true);
  assert.ok(!reach.reachable.has("helper.js"));
  const hits = reach.mentionsOf("helper.js", "helper.js");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, "bg.js");
});

// End-to-end with the real fixture schema: it defines messageDisplayScripts.
// register with a rel-url file parameter, so the derivation marks it a loader
// and the file it registers is reachable (no fake schema, no hardcoding).
test("reachability finds files registered via a schema-derived loader", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `messenger.messageDisplayScripts.register({ js: [{ file: "inject.js" }] });`,
    "inject.js": `console.log(1);`,
  };
  const ctx = ctxFrom(files, manifest, fixtureSchema);
  assert.ok((await buildReachability(ctx)).reachable.has("inject.js"));
});

// A bridge loader (tabs.create) adds an edge the same way.
test("reachability follows schema-derived and bridge loader APIs", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `messenger.messageDisplayScripts.register({ js: [{ file: "inject.js" }] });\nbrowser.tabs.create({ url: "page.html" });`,
    "inject.js": `console.log(1);`,
    "page.html": "<html></html>",
  };
  const ctx = ctxFrom(files, manifest, fixtureSchema);
  const reach = await buildReachability(ctx);
  assert.ok(reach.reachable.has("inject.js")); // schema-derived register
  assert.ok(reach.reachable.has("page.html")); // bridge tabs.create
});

// A tabs.executeScript({file}) path resolves against the host PAGE's directory
// (Gecko's "current page URL"), not the script's own location. A background PAGE
// in src/ hosts src/background.js there, so "message-unescape.js" resolves to
// src/message-unescape.js next to the page and is reachable, not an orphan.
test("reachability resolves tabs.executeScript file against the host page dir", async () => {
  const manifest = {
    manifest_version: 2,
    background: { page: "src/background.html" },
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "src/background.html": `<script src="background.js"></script>`,
    "src/background.js": `browser.tabs.executeScript(id, { file: "message-unescape.js" });`,
    "src/message-unescape.js": `console.log(1);`,
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  assert.ok(reach.reachable.has("src/message-unescape.js"));
});

// unused-files: junk and a clearly-orphaned file are findings (the registry stamps
// their severity). A file whose name is only string-mentioned is an ambiguous case
// the rule escalates to a reviewer. Allowlisted and reachable files are left alone
// entirely.
const manualItems = (result) => result.escalations ?? [];

test("unused-files: junk + orphan are findings, mentioned -> escalation", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `const n = "maybe.js";\nconsole.log(n);`,
    ".DS_Store": "",
    // This linter's own download cache, left behind by a run in the add-on folder.
    "WEBEXT-LINTER-CACHE/mozilla-hash-db/dispensary-hashes.txt": "x",
    "orphan.js": `console.log(1);`,
    "maybe.js": `console.log(2);`, // string-mentioned in bg.js -> ambiguous
    LICENSE: "MIT",
    "vendor/d3/LICENCE": "ISC", // en-GB spelling, extensionless: allowlisted too
    // The companion-file convention for a vendored library carries the doc name
    // in the EXTENSION rather than the basename. Such a file is legally shipped
    // and must never be reported as unused.
    "vendor/pdf-lib.LICENSE": "MIT",
    "vendor/jszip.licence": "MIT",
    "THIRD_PARTY.md": "attributions",
    "README.md": "# x",
    "README_DE.md": "# x", // localized doc variant: allowlisted, not flagged
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  const manual = manualItems(result).map((m) => m.file);
  assert.ok(found.includes(".DS_Store"));
  const cache = "WEBEXT-LINTER-CACHE/mozilla-hash-db/dispensary-hashes.txt";
  assert.equal(
    result.findings.find((f) => f.file === cache)?.severity,
    null,
    "the linter's cache folder is junk, like a dotdir"
  );
  assert.ok(found.includes("orphan.js"));
  assert.equal(
    result.findings.find((f) => f.file === ".DS_Store").severity,
    null
  );
  assert.ok(manual.includes("maybe.js")); // ambiguous -> a manual note (no token)
  assert.ok(!found.includes("LICENSE") && !manual.includes("LICENSE"));
  const licence = "vendor/d3/LICENCE";
  assert.ok(!found.includes(licence) && !manual.includes(licence));
  for (const doc of [
    "vendor/pdf-lib.LICENSE",
    "vendor/jszip.licence",
    "THIRD_PARTY.md",
  ]) {
    assert.ok(!found.includes(doc) && !manual.includes(doc), doc);
  }
  // Localized README variants are docs too, neither flagged nor escalated.
  for (const doc of ["README.md", "README_DE.md"]) {
    assert.ok(!found.includes(doc) && !manual.includes(doc));
  }
  assert.ok(!found.includes("bg.js")); // reachable
  // The add-on's own manifest.json is the ENTRY POINT: nothing in the add-on can reference it,
  // so "unreferenced" says nothing about whether it is used. A built XPI's filpus holds
  // it, so the skip has to live here.
  assert.ok(
    !found.includes("manifest.json") && !manual.includes("manifest.json"),
    "the add-on manifest is neither reported nor escalated"
  );
});

// The build-manager files, in a BUILT XPI. Two of them have a reader there: the ROOT
// package.json, which an XPI uses to declare VENDORED libraries, and the ROOT lock beside
// it, which pins whatever that package.json declares as a range (xpi-lock-file-missing asks for
// it). The review cannot both ask for a file and report it as unused. Everything else in
// that family is read by nothing and is what this check exists to report - a lock BELOW the
// root included, since only the root's is consulted.
test("unused-files exempts the root package.json and lock, not one below the root", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "package.json": '{"dependencies":{"lodash":"4.17.21"}}',
    "package-lock.json": "{}",
    "pnpm-lock.yaml": "x: 1",
    "lib/vendored/package.json": '{"name":"vendored"}',
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const reported = [
    ...result.findings.map((f) => f.file),
    ...manualItems(result).map((m) => m.file),
  ];

  for (const read of ["package.json", "package-lock.json", "pnpm-lock.yaml"]) {
    assert.ok(
      !reported.includes(read),
      `the root ${read} is read by the vendoring resolution`
    );
  }
  for (const read_by_nothing of ["lib/vendored/package.json"]) {
    assert.ok(reported.includes(read_by_nothing), read_by_nothing);
  }
});

// The mention net is path-aware: a reference whose path resolves to a DIFFERENT
// packaged file must not make an unrelated same-basename file look mentioned. A
// bare basename (no resolvable path) is still caught, so recall is preserved.
test("mentionsOf is path-aware: a path-resolved reference ignores a same-basename namesake", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `import "./lib/button.js";\n// bare ref to widget.js in a comment`,
    "lib/button.js": `export const x = 1;`,
    "dead/button.js": `export const y = 2;`,
    "dead/widget.js": `export const z = 3;`,
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  // "./lib/button.js" resolves to lib/button.js, NOT to dead/button.js.
  assert.deepEqual(reach.mentionsOf("dead/button.js"), []);
  assert.deepEqual(
    reach.mentionsOf("lib/button.js").map((m) => m.file),
    ["bg.js"]
  );
  // A bare "widget.js" (no resolvable path) still counts.
  assert.deepEqual(
    reach.mentionsOf("dead/widget.js").map((m) => m.file),
    ["bg.js"]
  );
});

// End to end through the check: a genuinely-unused file whose basename collides
// with a referenced library file (e.g. an add-on's own widgets/button.js vs a
// vendored components/button/button.js) is a clear ORPHAN finding, not an
// ambiguous escalation - so it is reported, not hidden behind a manual review.
test("unused-files: a basename colliding with a referenced library file is still an orphan", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `import "./lib/button.js";`,
    "lib/button.js": `export const x = 1;`,
    "dead/button.js": `export const y = 2;`,
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  const manual = manualItems(result).map((m) => m.file);
  assert.ok(found.includes("dead/button.js"), "collision orphan is a finding");
  assert.ok(!manual.includes("dead/button.js"), "not escalated to manual");
  assert.ok(!found.includes("lib/button.js")); // reachable, used
});

// Where an extension does not settle it - a .txt, or no extension at all - a known
// doc name in the basename does, so LICENSE and AUTHORS are exempt while Makefile
// and a build log are not. Substring matching covers localized and variant names
// with any separator. A code file is turned away by its extension whatever it is
// called, so the exemption cannot hide code.
test("unused-files: an unsettled extension is exempt by name, code never is", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    LICENSE: "MIT",
    AUTHORS: "someone",
    "README.txt": "# plain-text readme",
    "CHANGELOG.v2.txt": "# variant name",
    "Description_DE.txt": "# localized variant (underscore)",
    "README.de.txt": "# localized variant (dotted)",
    Makefile: "all:\n\techo hi",
    "build-log.txt": "npm WARN ...",
    "history.js": `console.log("orphan code, not a doc");`,
    "README.js": `console.log("not a readme");`,
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  const manual = manualItems(result).map((m) => m.file);
  const flagged = (f) => found.includes(f) || manual.includes(f);
  for (const doc of [
    "LICENSE",
    "AUTHORS",
    "README.txt",
    "CHANGELOG.v2.txt",
    "Description_DE.txt",
    "README.de.txt",
  ]) {
    assert.ok(!flagged(doc), `${doc} should be allowlisted`);
  }
  // Nothing vouches for these: a build tool's own file and a build log are the
  // packaging debris the report exists to surface.
  assert.ok(flagged("Makefile"), "Makefile should still be flagged");
  assert.ok(flagged("build-log.txt"), "build-log.txt should still be flagged");
  // A code file is NOT allowlisted, even when named like a doc/metadata file.
  assert.ok(flagged("history.js"), "history.js should still be flagged");
  assert.ok(flagged("README.js"), "README.js should still be flagged");
});

// A documentation extension settles the question on its own, whatever the file is
// called: markdown and reStructuredText carry no code, so an unreferenced one is
// documentation the add-on ships rather than packaging debris. A .txt does not
// settle it - it is as much a build artifact as a document - which is exactly what
// this check exists to surface.
test("unused-files: a documentation extension is exempt, but an unnamed .txt is not", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "notes.md": "# scratch notes",
    "docs/architecture.md": "# how it fits together",
    "guide.markdown": "# the long spelling",
    "protocol.rst": "the other markup",
    "data.txt": "not named like a document",
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  const manual = manualItems(result).map((m) => m.file);
  const flagged = (f) => found.includes(f) || manual.includes(f);
  for (const doc of [
    "notes.md",
    "docs/architecture.md",
    "guide.markdown",
    "protocol.rst",
  ]) {
    assert.ok(!flagged(doc), `${doc} should be exempt`);
  }
  assert.ok(flagged("data.txt"), "an unnamed .txt is still reported");
});

// Junk by name outranks the exemptions, so a leaked build/editor directory is
// reported for what it is even when everything in it is documentation - shipping
// .git/ or .vscode/ is the finding, whatever the file inside happens to be.
test("unused-files: markdown inside a junk directory is still junk", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    ".git/COMMIT_EDITMSG.md": "wip",
    ".github/ISSUE_TEMPLATE/bug.md": "# template",
    ".vscode/notes.md": "# editor notes",
    "README.md~": "# an editor backup",
    "notes.md": "# a document the add-on ships",
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  for (const junk of [
    ".git/COMMIT_EDITMSG.md",
    ".github/ISSUE_TEMPLATE/bug.md",
    ".vscode/notes.md",
    "README.md~",
  ]) {
    assert.ok(found.includes(junk), `${junk} should be reported as junk`);
  }
  // Markdown that is not junk keeps its exemption.
  assert.ok(!found.includes("notes.md"));
});

// The pre-flight narrates each unreachable candidate it assesses to the feed via
// ctx.note, carrying its deterministic verdict (unsure = escalated to a reviewer,
// fail = a clear orphan) and the loaders (file:line) it examined - so a reviewer
// can re-check them even though the report shows only the final outcome.
test("unused-files notes the loaders it examined per candidate", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `const n = "maybe.js";\nconsole.log(n);`, // live referrer
    "maybe.js": `console.log(2);`, // mentioned by reachable bg.js -> unsure
    "orphan.js": `console.log(1);`, // referenced by nothing -> fail
    ".DS_Store": "", // junk by name -> fail
  };
  const ctx = ctxFrom(files, manifest);
  const notes = [];
  ctx.note = (at, item, verdict) =>
    notes.push({ file: at.file, item, verdict });
  await unusedFiles.run(ctx);

  const maybe = notes.find((n) => n.file === "maybe.js");
  assert.equal(maybe.verdict, VERDICT.UNSURE);
  assert.equal(maybe.item, "referenced by bg.js:1"); // referrer file:line traced

  const orphan = notes.find((n) => n.file === "orphan.js");
  assert.equal(orphan.verdict, VERDICT.FAIL);
  assert.equal(orphan.item, "referenced by no loaded file");

  // The name-based junk branch is narrated too, so the feed trail is complete.
  assert.deepEqual(
    notes.find((n) => n.file === ".DS_Store"),
    {
      file: ".DS_Store",
      item: "hidden/junk file",
      verdict: VERDICT.FAIL,
    }
  );
});

// loaderTrace (shared by unused-files + minimize-WAR) renders the three cases:
// referrers sorted by (file, line) with a dead-code marker when none is live, a
// runtime-loader hint, and the no-loader fallback.
test("loaderTrace formats referrers / dynamic loaders / none", async () => {
  const noDyn = { hasDynamicLoaders: false, dynamicLoaderSites: [] };
  assert.equal(
    loaderTrace(
      noDyn,
      [
        { file: "b.js", line: 10 },
        { file: "a.js", line: 5 },
      ],
      true
    ),
    "referenced by a.js:5, b.js:10"
  );
  assert.equal(
    loaderTrace(noDyn, [{ file: "d.js", line: 8 }], false),
    "referenced by d.js:8 (dead code only)"
  );
  assert.equal(loaderTrace(noDyn, [], false), "referenced by no loaded file");
  const dyn = {
    hasDynamicLoaders: true,
    dynamicLoaderSites: [{ file: "bg.js" }],
  };
  assert.equal(
    loaderTrace(dyn, [], false),
    "a runtime loader may build its path (bg.js)"
  );
});

// A README-only reference is documentation, not a runtime load, so the asset
// is a clear orphan (a finding), not an ambiguous "mentioned" case (escalation).
test("unused-files: a doc-only reference does not count as a mention", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "README.md": `![banner](Images/banner.png)`, // only mention is in docs
    "Images/banner.png": "",
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  assert.ok(result.findings.some((f) => f.file === "Images/banner.png"));
  assert.ok(!manualItems(result).some((m) => m.file === "Images/banner.png"));
});

// minimize-WAR pre-flight: an over-broad resource pattern is a finding. A
// concrete resource no content script loads is a finding. A loaded one is fine.
// A match like <all_urls> is not a file and is never reported by this check.
test("minimize-WAR flags over-broad exposure and unloaded resources", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["*://*/*"] }],
    web_accessible_resources: [
      { resources: ["used.png", "unused.png", "*"], matches: ["<all_urls>"] },
    ],
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "cs.js": `browser.runtime.getURL("used.png");`,
    "used.png": "",
    "unused.png": "",
  };
  const items = (await minimizeWar.run(ctxFrom(files, manifest))).findings.map(
    (o) => o.item
  );
  assert.ok(items.includes("*")); // over-broad resource
  assert.ok(!items.includes("<all_urls>")); // a match is not a file - not reported
  assert.ok(items.includes("unused.png")); // exposed but unloaded (unambiguous)
  assert.ok(!items.includes("used.png")); // loaded by a content script
});

// An ambiguous file (mentioned but not statically reached) becomes a candidate
// per suspected loader site. The rule itself decides nothing. With no
// token each resolves to a manual note on the file F, and every candidate points
// at the loader site (bg.js) the reviewer would follow.
test("unused-files makes a candidate per ambiguous file's loader site", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `// see good.js\n// see bad.js`, // mentions both -> both ambiguous
    "good.js": `console.log(1);`,
    "bad.js": `console.log(2);`,
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  assert.equal(result.findings.length, 0);
  assert.deepEqual(
    manualItems(result)
      .map((m) => m.file)
      .sort(),
    ["bad.js", "good.js"]
  );
});

// An ambiguous exposed resource escalates too, named by the exposed file.
test("minimize-WAR escalates an ambiguous exposed resource", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["https://example.com/*"] }],
    web_accessible_resources: [
      { resources: ["maybe.png"], matches: ["https://example.com/*"] },
    ],
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "cs.js": `// references maybe.png by a runtime-built path`,
    "maybe.png": "",
  };
  const result = await minimizeWar.run(ctxFrom(files, manifest));
  assert.ok(manualItems(result).some((m) => m.item === "maybe.png"));
});

// A file referenced only by another UNREACHABLE file (with no live dynamic
// loader) is a clear orphan, settled deterministically as a finding - no reviewer
// is asked, because dead code cannot load it.
test("unused-files: a file named only by dead code is a finding", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "dead.html": `<script src="dead.js"></script>`, // unreachable
    "dead.js": `console.log(2);`, // named only by the unreachable dead.html
  };
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  const found = result.findings.map((f) => f.file);
  assert.ok(found.includes("dead.html"));
  assert.ok(found.includes("dead.js"));
  assert.deepEqual(result.escalations, []); // nothing ambiguous -> nothing escalated
});

// A dynamic loader that sits in unreachable code never runs, so it must not set
// hasDynamicLoaders nor drag unrelated orphans to a reviewer.
test("unused-files: a dynamic loader in dead code does not force escalation", async () => {
  const manifest = { manifest_version: 3, background: { scripts: ["bg.js"] } };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "bg.js": `console.log(1);`,
    "orphan-loader.js": `const p = "x";\nbrowser.runtime.getURL(p);`,
    "asset.png": ``, // unreachable, referenced by nothing
  };
  const reach = await buildReachability(ctxFrom(files, manifest));
  assert.equal(reach.hasDynamicLoaders, false); // the dead loader is dropped
  const result = await unusedFiles.run(ctxFrom(files, manifest));
  assert.ok(result.findings.map((f) => f.file).includes("asset.png"));
  assert.deepEqual(result.escalations, []);
});

// minimize-WAR: a resource named only by dead code, with no live dynamic loader,
// is plainly needless exposure - a deterministic finding, not an escalation.
test("minimize-WAR: a resource named only by dead code is a finding", async () => {
  const manifest = {
    manifest_version: 3,
    content_scripts: [{ js: ["cs.js"], matches: ["https://example.com/*"] }],
    web_accessible_resources: [
      { resources: ["res.png"], matches: ["https://example.com/*"] },
    ],
  };
  const files = {
    "manifest.json": JSON.stringify(manifest),
    "cs.js": `console.log(1);`, // does not reference res.png
    "dead.html": `<img src="res.png">`, // names res.png, but is unreachable
    "res.png": ``,
  };
  const result = await minimizeWar.run(ctxFrom(files, manifest));
  assert.ok(result.findings.map((f) => f.item).includes("res.png"));
  assert.ok(!manualItems(result).some((m) => m.item === "res.png"));
});

// minimize-WAR: a match pattern (e.g. <all_urls>) is not a file and must never
// appear in this resource-minimization finding, and a file exposed by a glob
// anchors on the WAR pattern's line, not the file's coincidental occurrence
// elsewhere in the manifest.json (here the "icons" field).
test("minimize-WAR: no match patterns reported, and globbed files anchor on the pattern line", async () => {
  const manifest = {
    manifest_version: 3,
    icons: { 16: "icons/icon16.png", 48: "icons/icon48.png" },
    web_accessible_resources: [
      { resources: ["icons/*"], matches: ["<all_urls>"] },
    ],
  };
  const text = JSON.stringify(manifest, null, 2);
  const files = {
    "manifest.json": text,
    "icons/icon16.png": ``,
    "icons/icon48.png": ``,
  };
  const result = await minimizeWar.run(ctxFrom(files, manifest));
  const items = result.findings.map((f) => f.item);
  // The match pattern is not a file - never reported here.
  assert.ok(!items.includes("<all_urls>"));
  // The exposed icon files are reported.
  assert.ok(items.includes("icons/icon16.png"));
  // Anchored on the WAR pattern line ("icons/*"), not the "icons" field line.
  const patLine =
    text.split(/\r?\n/).findIndex((l) => l.includes('"icons/*"')) + 1;
  const iconsFieldLine =
    text.split(/\r?\n/).findIndex((l) => l.includes('"icons/icon16.png"')) + 1;
  assert.notEqual(patLine, iconsFieldLine); // the two tokens are on different lines
  const f16 = result.findings.find((f) => f.item === "icons/icon16.png");
  assert.equal(f16.loc.line, patLine);
});
