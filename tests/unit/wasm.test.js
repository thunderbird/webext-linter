// Unit tests for WebAssembly: the scanner of the places that run it and where their bytes come
// from, the identification of a module (told by its content type) as a trusted release (the
// hash database and the jsDelivr lookup), the readability of WebAssembly text in a source
// archive, and the cases of the two checks: wasm-module, one per module file, and
// wasm-runtime-code, one per place that runs a module that is no module file.

import { test } from "node:test";
import assert from "node:assert/strict";

import { scanWasmSites } from "../../src/parse/wasm-sites.js";
import { classifyBundled } from "../../src/lib/bundled.js";
import { resolveCdnLibraries } from "../../src/lib/cdn-lookup.js";
import { rawSha256 } from "../../src/normalize/hash.js";
import { setNetworkPacing } from "../../src/util/net.js";
import wasmModule from "../../src/checks/rules/wasm-module.js";
import wasmRuntimeCode from "../../src/checks/rules/wasm-runtime-code.js";
import wasmSourceUnreadable from "../../src/checks/rules/wasm-source-unreadable.js";
import { ARTIFACT_XPI, ARTIFACT_SCA } from "../../src/lib/artifacts.js";
import { addonOf } from "./manifest-ctx.js";
import { cdnMissCache, seedCdnHits, seededNet } from "../seed-caches.js";

setNetworkPacing({ intervalMs: 0, backoffMs: 0 });

/** A module's bytes: the WebAssembly magic and version, then `size` bytes of body, so two
 *  modules differ by their body. */
const WASM_TYPE = "application/wasm";
/** The content types of the given files: each a module. */
const modulesTyped = (...files) => new Map(files.map((f) => [f, WASM_TYPE]));
const module = (body, size = 2048) =>
  "\0asm\u0001\0\0\0" +
  body.repeat(Math.ceil(size / body.length)).slice(0, size);

// ---- the instantiation-site scanner ----

test("every call that compiles or instantiates a module is a site, with its import object", () => {
  const code = [
    "WebAssembly.instantiate(bytes, { env });",
    "WebAssembly.instantiateStreaming(fetch(url), imports);",
    "WebAssembly.compile(bytes);",
    "WebAssembly.compileStreaming(fetch(url));",
    "new WebAssembly.Module(bytes);",
    "new WebAssembly.Instance(mod, { env: { memory } });",
    'globalThis.WebAssembly["instantiate"](bytes);',
    "self.WebAssembly?.instantiate(bytes);",
  ].join("\n");
  assert.deepEqual(
    scanWasmSites(code).hits.map((h) => [h.line, h.api, h.imports]),
    [
      [1, "WebAssembly.instantiate", "{ env }"],
      [2, "WebAssembly.instantiateStreaming", "imports"],
      [3, "WebAssembly.compile", null],
      [4, "WebAssembly.compileStreaming", null],
      [5, "new WebAssembly.Module", null],
      [6, "new WebAssembly.Instance", "{ env: { memory } }"],
      [7, "WebAssembly.instantiate", null],
      [8, "WebAssembly.instantiate", null],
    ]
  );
});

// Only the global's own functions: an object of the add-on's that happens to have one of
// those names is not WebAssembly, and WebAssembly's other members compile nothing.
test("a same-named function of another object is no site", () => {
  const code = [
    "loader.instantiate(bytes);",
    "WebAssembly.validate(bytes);",
    "new WebAssembly.Memory({ initial: 1 });",
    "app.WebAssembly.instantiate(bytes);",
  ].join("\n");
  assert.deepEqual(scanWasmSites(code).hits, []);
});

// ---- identifying a shipped module ----

test("a module is identified by its hash, told by its content type, never as a script", () => {
  const bytes = module("sqlite");
  const addon = {
    files: new Map([
      ["lib/sqlite3.wasm", Buffer.from(bytes)],
      ["own.wasm", Buffer.from(module("own"))],
      ["vendor/declared.wasm", Buffer.from(module("declared"))],
      // Named like a module, but its content type says it is none.
      ["fake.wasm", Buffer.from("not a module")],
    ]),
    vendor: { set: new Set(["vendor/declared.wasm"]), folders: [] },
  };
  const bundled = classifyBundled(addon, {
    libraryHashes: new Map([
      [rawSha256(Buffer.from(bytes)), { name: "sqlite", version: "1" }],
    ]),
    contentTypes: modulesTyped(
      "lib/sqlite3.wasm",
      "own.wasm",
      "vendor/declared.wasm"
    ),
  });
  assert.deepEqual(bundled.classified, [], "no module is a script");
  assert.deepEqual(bundled.wasm, [
    {
      file: "lib/sqlite3.wasm",
      library: true,
      libraryId: { name: "sqlite", version: "1" },
    },
    { file: "own.wasm", library: false },
  ]);
});

// The jsDelivr lookup vouches for a module only by a POPULAR release: naming an obscure
// package as its source would vouch for nothing, so such a hit leaves the module as it was.
// A module too small to be a release is not looked up at all.
test("only a popular release found on jsDelivr vouches for a module", async () => {
  const files = {
    "popular.wasm": module("popular"),
    "obscure.wasm": module("obscure"),
    "tiny.wasm": module("tiny", 64),
  };
  const addon = {
    files: new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])),
  };
  addon.bundled = classifyBundled(addon, {
    contentTypes: modulesTyped(...Object.keys(files)),
  });
  const hit = (name) => ({
    type: "npm",
    name,
    version: "1.0.0",
    file: "/dist/x.wasm",
  });
  const hash = (file) => rawSha256(addon.files.get(file));
  const cacheDir = seedCdnHits(cdnMissCache(), {
    [hash("popular.wasm")]: hit("popular-pkg"),
    [hash("obscure.wasm")]: hit("obscure-pkg"),
  });
  const net = seededNet({
    popularity: {
      npm: {
        "popular-pkg": { downloads: 5000 },
        "obscure-pkg": { downloads: 5 },
      },
    },
  });
  await resolveCdnLibraries(addon, { net, cacheDir });
  const byFile = Object.fromEntries(addon.bundled.wasm.map((t) => [t.file, t]));
  assert.equal(byFile["popular.wasm"].library, true);
  assert.deepEqual(byFile["popular.wasm"].libraryId, {
    name: "popular-pkg",
    version: "1.0.0",
  });
  assert.equal(byFile["obscure.wasm"].library, false);
  assert.equal(byFile["obscure.wasm"].libraryId, undefined);
  assert.equal(byFile["tiny.wasm"].library, false);
});

// ---- wasm-source-unreadable ----

// Every WebAssembly text file of the source archive is a case: the agent reads it and decides
// whether it is source written to be read. The linter keeps no rule of its own.
test("each WebAssembly text file of the source archive is a case for the agent", () => {
  const { findings, escalations } = wasmSourceUnreadable.run({
    artifact: addonOf(
      {
        "src/named.wat": "(module (func $count (param i32)))",
        "src/disassembly.wat": "(module (func (;0;) (param i32)))",
        "src/notes.txt": "(module)",
      },
      ARTIFACT_SCA
    ),
  });
  assert.deepEqual(findings, []);
  assert.deepEqual(escalations.map((e) => e.file).sort(), [
    "src/disassembly.wat",
    "src/named.wat",
  ]);
});

// ---- where a place's bytes come from ----

const bytesOf = (code) => scanWasmSites(code).hits.map((h) => h.bytes);

// Only the file name counts: the folders around it, and a query or fragment, are dropped.
test("a literal names a module file by its file name", () => {
  assert.deepEqual(
    bytesOf(
      [
        'WebAssembly.instantiateStreaming(fetch("lib/a.wasm"), {});',
        'WebAssembly.instantiateStreaming(fetch(browser.runtime.getURL("/b.wasm")));',
        'WebAssembly.instantiateStreaming(fetch(new URL("../c.wasm", import.meta.url)));',
        'const r = await fetch("./d.wasm?v=2#x");',
        "WebAssembly.instantiate(await r.arrayBuffer());",
        'const u = messenger.runtime.getURL("e.wasm");',
        "WebAssembly.compileStreaming(fetch(u));",
      ].join("\n")
    ),
    [
      { kind: "name", name: "a.wasm" },
      { kind: "name", name: "b.wasm" },
      { kind: "name", name: "c.wasm" },
      { kind: "name", name: "d.wasm" },
      { kind: "name", name: "e.wasm" },
    ]
  );
});

// A literal remote URL is kept whole, in every form the scan follows - getURL() and
// new URL(…, import.meta.url) keep a full URL's host - and remote-resources reports it. A
// URL built at run time is unplaced, and so is one with any other scheme.
test("bytes in the code, a compiled module, remote bytes, or bytes the scan cannot place", () => {
  assert.deepEqual(
    bytesOf(
      [
        "const MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4]);",
        "WebAssembly.instantiate(MODULE, {});",
        'WebAssembly.instantiate(Uint8Array.from(atob("AGFzbQEAAAA="), (c) => c.charCodeAt(0)));',
        "const m = new WebAssembly.Module(MODULE);",
        "new WebAssembly.Instance(m, {});",
        "WebAssembly.instantiate(m, {});",
        "WebAssembly.instantiate(bytes, {});",
        'WebAssembly.instantiateStreaming(fetch("https://cdn.example.com/x.wasm"));',
        'const URL_ = "https://cdn.example.com/y.wasm";',
        "WebAssembly.instantiate(await (await fetch(URL_)).arrayBuffer(), {});",
        "WebAssembly.instantiateStreaming(fetch(base + name));",
        'WebAssembly.instantiateStreaming(fetch(browser.runtime.getURL("https://cdn.example.com/g.wasm")));',
        'WebAssembly.instantiateStreaming(fetch(new URL("https://cdn.example.com/u.wasm", import.meta.url)));',
        'WebAssembly.instantiateStreaming(fetch(new URL("data:application/wasm;base64,AA", import.meta.url)));',
        // The URL parser drops leading spaces and tabs, so they hide no scheme.
        'WebAssembly.instantiateStreaming(fetch(" data:application/wasm;base64,AA"));',
        'WebAssembly.instantiateStreaming(fetch(browser.runtime.getURL("\\tblob:moz-extension://ext/1234")));',
        'WebAssembly.instantiateStreaming(fetch(" x.wasm\\t"));',
      ].join("\n")
    ),
    [
      { kind: "code" },
      { kind: "code" },
      { kind: "code" },
      { kind: "module" },
      { kind: "module" },
      null,
      { kind: "remote", url: "https://cdn.example.com/x.wasm" },
      { kind: "remote", url: "https://cdn.example.com/y.wasm" },
      null,
      { kind: "remote", url: "https://cdn.example.com/g.wasm" },
      { kind: "remote", url: "https://cdn.example.com/u.wasm" },
      null,
      null,
      null,
      { kind: "name", name: "x.wasm" },
    ]
  );
});

// ---- the two checks ----

/**
 * The ctx both checks read: the artifact under review and its data.
 * @param {object} o
 * @param {Record<string, string>} o.files  The artifact's files.
 * @param {string} [o.kind]  ARTIFACT_XPI or ARTIFACT_SCA.
 * @param {Array<object>} [o.tags]  The identified modules. By default every module,
 *   unidentified.
 * @param {object[]} [o.results]  The vendor results.
 * @param {Record<string, string>} [o.code]  Each script's code, scanned for its places.
 * @param {string[]} [o.nonAuthored]  The trusted library files.
 */
function wasmCtx({
  files,
  kind = ARTIFACT_XPI,
  tags,
  results = [],
  code = {},
  nonAuthored = [],
}) {
  const modules = Object.keys(files).filter((f) =>
    String(files[f]).startsWith("\0asm")
  );
  return {
    artifact: addonOf({ ...files, ...code }, kind),
    contentTypes: async () => modulesTyped(...modules),
    bundled: async () => ({
      nonAuthored: new Set(nonAuthored),
      untrusted: [],
      wasm: tags ?? modules.map((file) => ({ file, library: false })),
    }),
    vendor: async () => ({ results }),
    jsSources: async () =>
      Object.entries(code).map(([file, text]) => ({
        file,
        extracted: { wasmSites: scanWasmSites(text) },
      })),
  };
}

/** The cases a check raises, as file, line, item and hint. */
const casesOf = async (check, ctx) =>
  (await check.run(ctx)).escalations.map((e) => ({
    file: e.file,
    line: e.loc?.line ?? null,
    item: e.item ?? null,
    hint: e.hint ?? null,
  }));

// A trusted release - by the hash list or a verified VENDOR source - raises no case. Every other
// module file is one case, a black box, naming the places that name its file.
test("each module file with no trusted release is one wasm-module case", async () => {
  const sqlite = module("sqlite");
  const ctx = wasmCtx({
    files: {
      "lib/sqlite3.wasm": sqlite,
      "lib/vendored.wasm": module("vendored"),
      "own.wasm": module("own"),
      "data/core.json": module("renamed"),
    },
    tags: [
      {
        file: "lib/sqlite3.wasm",
        library: true,
        libraryId: { name: "sqlite", version: "1" },
      },
      { file: "own.wasm", library: false },
      { file: "data/core.json", library: false },
    ],
    results: [
      {
        path: "lib/vendored.wasm",
        outcome: "verified",
        source: "https://cdn.example.com/v.wasm",
      },
    ],
    code: {
      "bg.js": [
        'WebAssembly.instantiateStreaming(fetch("own.wasm"), { env });',
        'WebAssembly.instantiateStreaming(fetch("own.wasm"), { env });',
      ].join("\n"),
    },
  });
  assert.deepEqual(await casesOf(wasmModule, ctx), [
    {
      file: "own.wasm",
      line: null,
      item: "no trusted release",
      hint: "named at bg.js:1, bg.js:2",
    },
    {
      file: "data/core.json",
      line: null,
      item: "no trusted release",
      hint: "the scan traced no WebAssembly call to it",
    },
  ]);
  // Both places name a module file: no wasm-runtime-code case.
  assert.deepEqual(await casesOf(wasmRuntimeCode, ctx), []);
});

test("each place that runs no module file is one wasm-runtime-code case", async () => {
  const ctx = wasmCtx({
    files: { "own.wasm": module("own") },
    code: {
      "bg.js": [
        "const MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4]);",
        "const m = new WebAssembly.Module(MODULE);",
        "new WebAssembly.Instance(m, { env: { report } });",
        "WebAssembly.instantiate(bytes, { env });",
        'WebAssembly.instantiateStreaming(fetch("missing.wasm"), {});',
        // Remote code, which remote-resources reports: no case here.
        'WebAssembly.instantiateStreaming(fetch("https://cdn.example.com/x.wasm"), {});',
        'WebAssembly.instantiateStreaming(fetch(new URL("https://cdn.example.com/x.wasm", import.meta.url)), {});',
      ].join("\n"),
    },
  });
  assert.deepEqual(await casesOf(wasmRuntimeCode, ctx), [
    {
      file: "bg.js",
      line: 2,
      item: "new WebAssembly.Module",
      hint: "bytes written into the code. Imports: given where the module is instantiated",
    },
    {
      file: "bg.js",
      line: 4,
      item: "WebAssembly.instantiate",
      hint: "bytes the scan cannot place (the module files: own.wasm). Imports: { env }",
    },
    {
      file: "bg.js",
      line: 5,
      item: "WebAssembly.instantiateStreaming",
      hint: "names missing.wasm, which the add-on does not hold. Imports: {}",
    },
  ]);
});

// A call that only compiles takes no import object, so its hint says where its imports are
// given rather than "none". A call that takes one but is given none still says "none".
test("a compile-only place names where its imports are given", async () => {
  const ctx = wasmCtx({
    files: {},
    code: {
      "bg.js": [
        "WebAssembly.compile(bytes);",
        "WebAssembly.instantiate(bytes);",
      ].join("\n"),
    },
  });
  assert.deepEqual(
    (await casesOf(wasmRuntimeCode, ctx)).map((c) => [c.item, c.hint]),
    [
      [
        "WebAssembly.compile",
        "bytes the scan cannot place (the add-on holds no module file). Imports: given where the module is instantiated",
      ],
      [
        "WebAssembly.instantiate",
        "bytes the scan cannot place (the add-on holds no module file). Imports: none",
      ],
    ]
  );
});

// Experiment code is judged as any other code: a module file it runs is a wasm-module case
// naming that place, and bytes it writes into the code are a wasm-runtime-code case. Whatever
// the reference graph counts as Experiment code, nothing is rejected for running WebAssembly.
test("WebAssembly in Experiment code is judged where it runs, as anywhere else", async () => {
  const ctx = {
    ...wasmCtx({
      files: { "tally.wasm": module("tally") },
      code: {
        "api/impl.js": [
          'WebAssembly.instantiateStreaming(fetch("tally.wasm"), { env });',
          "WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), {});",
        ].join("\n"),
      },
    }),
    manifest: {
      json: {
        manifest_version: 2,
        experiment_apis: {
          tally: {
            parent: { scopes: ["addon_parent"], script: "api/impl.js" },
          },
        },
      },
    },
  };
  assert.deepEqual(await casesOf(wasmModule, ctx), [
    {
      file: "tally.wasm",
      line: null,
      item: "no trusted release",
      hint: "named at api/impl.js:1",
    },
  ]);
  assert.deepEqual(
    (await casesOf(wasmRuntimeCode, ctx)).map((c) => [c.file, c.line, c.item]),
    [["api/impl.js", 2, "WebAssembly.instantiate"]]
  );
});

// A trusted library is trusted, its modules with it: no place in its own code is a case, bytes
// written into the code included.
test("a trusted library's own code raises no case", async () => {
  const ctx = wasmCtx({
    files: {},
    nonAuthored: ["lib/glue.js"],
    code: {
      "lib/glue.js": [
        "WebAssembly.instantiate(bytes, imports);",
        'WebAssembly.instantiate(Uint8Array.from(atob("AGFzbQEAAAA=")), {});',
      ].join("\n"),
    },
  });
  assert.deepEqual(await casesOf(wasmRuntimeCode, ctx), []);
});

// The file name matches across folders: a committed module is the file a built path names,
// and a name the archive does not hold is a module the release build makes, which is no case.
test("a source review matches a module file by name, and a built module is no case", async () => {
  const ctx = wasmCtx({
    kind: ARTIFACT_SCA,
    files: { "src/lib/tally.wasm": module("tally") },
    code: {
      "src/bg.js": [
        'WebAssembly.instantiateStreaming(fetch("../lib/TALLY.wasm?v=2"), {});',
        'WebAssembly.instantiateStreaming(fetch("vowels.wasm"), {});',
      ].join("\n"),
    },
  });
  assert.deepEqual(await casesOf(wasmModule, ctx), [
    {
      file: "src/lib/tally.wasm",
      line: null,
      item: "no trusted release",
      hint: "named at src/bg.js:1",
    },
  ]);
  // vowels.wasm is not in the archive: the release build makes it, from source the review
  // reads, so it is no case.
  assert.deepEqual(await casesOf(wasmRuntimeCode, ctx), []);
});
