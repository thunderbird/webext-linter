// Unit tests for the remote-code scanners and check.

import { withManifest, parsed, manifestOf } from "./manifest-ctx.js";
import { VERDICT } from "../../src/lib/enum.js";
import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyUrl } from "../../src/scan/url.js";
import { URL_CLASS, REF_KIND } from "../../src/lib/enum.js";
import {
  scanHtmlRemoteRefs,
  scanHtmlInlineCssRefs,
} from "../../src/scan/html.js";
import { scanCssRemoteRefs } from "../../src/scan/css.js";
import { scanRemoteJs } from "../../src/parse/remote-js.js";
import remoteScript from "../../src/checks/rules/remote-resources.js";
import vendoredRemote from "../../src/checks/rules/vendored-remote-resources.js";
import evalCall from "../../src/checks/rules/eval-call.js";
import cspUnsafeEval from "../../src/checks/rules/csp-unsafe-eval.js";
import cspLocalScriptSource from "../../src/checks/rules/csp-local-script-source.js";
import cspUnsafeInline from "../../src/checks/rules/csp-unsafe-inline.js";
import remoteEval from "../../src/checks/rules/remote-eval.js";
import { getEvalScan } from "../../src/lib/eval-scan.js";
import { formatNote } from "../../src/checks/registry.js";

// ---- url classifier ----
// http(s), protocol-relative //, ftp and wss URLs classify as remote, data:/blob:
// as embedded, relative paths, moz-extension: and other schemes, fragments and ""
// as local.
test("classifyUrl distinguishes remote / embedded / local", async () => {
  for (const u of [
    "https://x/y.js",
    "http://x",
    "//cdn/x.js",
    "ftp://x",
    "wss://x",
    "//cdn.example/x.js",
  ]) {
    assert.equal(classifyUrl(u), URL_CLASS.REMOTE, u);
  }
  assert.equal(classifyUrl("data:text/js,alert(1)"), URL_CLASS.EMBEDDED);
  assert.equal(classifyUrl("blob:abc"), URL_CLASS.EMBEDDED);
  for (const u of [
    "lib/x.js",
    "/lib/x.js",
    "moz-extension://x",
    "moz-extension://abc/x",
    "chrome://x/content/a.js",
    "javascript:void(0)",
    "#frag",
    "",
  ]) {
    assert.equal(classifyUrl(u), URL_CLASS.LOCAL, u);
  }
});

// The scheme is read the way the browser reads it, so a URL the browser loads from
// the network is remote however loosely it is spelled. A value the URL parser
// rejects (a broken authority) is judged by the scheme it is written with, and is
// remote when it has none.
test("classifyUrl reads a scheme the way the browser parses it", () => {
  for (const u of [
    "https:/evil/x.js",
    "http:evil/x",
    "https:\\\\evil/x",
    "ht\ttps://evil/x",
    "http://",
    "//a b/x.js",
  ]) {
    assert.equal(classifyUrl(u), URL_CLASS.REMOTE, JSON.stringify(u));
  }
  assert.equal(classifyUrl("da\nta:text/js,alert(1)"), URL_CLASS.EMBEDDED);
  assert.equal(classifyUrl("moz-extension://a b/x.js"), URL_CLASS.LOCAL);
});

// ---- HTML ----
// Remote <script>, stylesheet <link> and <iframe> yield three remote refs
// (kinds script/css/content) while a local <script src> stays classified local.
test("HTML scan flags remote script/link/iframe, ignores local", async () => {
  const refs = scanHtmlRemoteRefs(
    `<script src="https://cdn/x.js"></script>
         <script src="local.js"></script>
         <link rel="stylesheet" href="https://cdn/s.css">
         <iframe src="https://evil/p.html"></iframe>`
  );
  const remote = refs.filter((r) => r.klass.remote);
  assert.equal(remote.length, 3);
  assert.deepEqual(
    new Set(remote.map((r) => r.kind)),
    new Set([REF_KIND.CONTENT, REF_KIND.CSS, REF_KIND.SCRIPT])
  );
  assert.ok(refs.some((r) => r.kind.script && r.klass.local));
});

// <object> loads its data attribute and <embed> its src, so a remote one of each is
// remote content like an <iframe>.
test("HTML scan flags a remote object data and embed src as content", async () => {
  const refs = scanHtmlRemoteRefs(
    `<object data="https://evil.example.com/a"></object>
         <embed src="https://evil.example.com/b">`
  );
  assert.deepEqual(
    refs.filter((r) => r.klass.remote && r.kind.content).map((r) => r.tag),
    ["object", "embed"]
  );
});

// ---- CSS ----
// A remote @import and a remote url() are reported (kinds import/url). A local
// @import and a relative font url() are ignored.
test("CSS scan flags remote @import and url(), not local", async () => {
  const refs = scanCssRemoteRefs(
    `@import url("https://cdn/a.css");
         @import "local.css";
         body { background: url(https://cdn/bg.png); }
         div { background: url("fonts/x.woff"); }`
  );
  const remote = refs.filter((r) => r.klass.remote);
  assert.deepEqual(
    new Set(remote.map((r) => r.kind)),
    new Set([REF_KIND.IMPORT, REF_KIND.URL])
  );
});

// A url() inside a CSS comment is skipped and a data: URI containing a literal
// ')' does not break parsing, so only the one genuine remote url() is reported.
test("CSS scan ignores url() in comments and handles ')' inside a data URI", async () => {
  const refs = scanCssRemoteRefs(
    `/* see url(https://commented.example.com/x.css) */
     body { background: url("data:image/png;base64,AA)BB"); }
     a { background-image: url(https://cdn.example.com/i.png); }`
  );
  const remote = refs.filter((r) => r.klass.remote);
  // Only the real remote url() counts: the commented one is a comment node,
  // and the data: URI (with a ')' inside) is embedded, not remote.
  assert.equal(remote.length, 1);
  assert.equal(remote[0].url, "https://cdn.example.com/i.png");
});

// CSS is read as the browser reads it: escapes are decoded before a name or a URL is
// matched, an image-set() loads each of its URLs, and a construct a stricter parser refuses
// costs nothing else in the sheet. Each of these loads a remote resource.
test("CSS scan reads escapes and image-set() as the browser does", () => {
  const remote = (css) =>
    scanCssRemoteRefs(css)
      .filter((r) => r.klass.remote)
      .map((r) => [r.kind === REF_KIND.IMPORT ? "import" : "url", r.url]);
  assert.deepEqual(remote("a { background: url(htt\\70://evil.com/a); }"), [
    ["url", "http://evil.com/a"],
  ]);
  assert.deepEqual(remote("a { background: u\\72l(http://evil.com/a); }"), [
    ["url", "http://evil.com/a"],
  ]);
  assert.deepEqual(
    remote(
      'a { background: image-set("http://evil.com/a" 1x, url(b.png) 2x); }'
    ),
    [["url", "http://evil.com/a"]]
  );
  assert.deepEqual(
    remote(
      "@\\69mport url(http://evil.com/a.css);\na { b: url(http://evil.com/c); }"
    ),
    [
      ["import", "http://evil.com/a.css"],
      ["url", "http://evil.com/c"],
    ]
  );
  // What is local stays local, escaped or not, and an @import inside a block is none.
  assert.deepEqual(
    remote("a { background: url(a.png) url(\\61.png) image-set('b.png' 1x); }"),
    []
  );
  assert.deepEqual(
    scanCssRemoteRefs('a { @import "x.css"; }').map((r) => r.kind),
    []
  );
});

// ---- inline CSS in HTML ----
// CSS inside HTML is scanned with the same css scanner, with lines offset to the
// HTML file: a remote @import in a <style> reports at its file line, a remote
// url() in a style= attribute at the element's line, and local refs are ignored.
test("inline CSS scan flags remote @import in <style> and url() in style=", async () => {
  const html =
    `<!doctype html>\n` + // line 1
    `<head>\n` + // line 2
    `<style>\n` + // line 3
    `@import url("https://cdn/a.css");\n` + // line 4
    `body { background: url("local.png"); }\n` + // line 5 (local)
    `</style>\n` + // line 6
    `</head>\n` + // line 7
    `<body><div style="background:url(https://cdn/bg.png)"></div></body>`; // line 8
  const remote = scanHtmlInlineCssRefs(html).filter((r) => r.klass.remote);
  assert.deepEqual(
    remote.map((r) => [r.kind, r.line]).sort((a, b) => a[1] - b[1]),
    [
      [REF_KIND.IMPORT, 4],
      [REF_KIND.URL, 8],
    ]
  );
  assert.ok(!remote.some((r) => r.url.includes("local.png")));
});

// remote-resources surfaces an inline-<style> remote @import as a finding, exactly
// like a remote ref in a standalone .css file.
test("remote-resources flags a remote @import inside an inline <style>", async () => {
  const ctx = fakeCtx(
    {
      "page.html": `<head><style>@import url("https://cdn/f.css");</style></head>`,
    },
    { manifest_version: 3, name: "x", version: "1" }
  );
  const items = (await remoteScript.run(withManifest(ctx))).findings.map(
    (f) => f.item
  );
  assert.ok(items.some((i) => i.includes("cdn/f.css")));
});

// ---- JS ----
function types(code) {
  return scanRemoteJs(code).hits.map((h) => h.type);
}

// Static import, dynamic import() and importScripts() with remote URLs all flag
// (import as remote-import, importScripts as remote-importscripts). A relative
// "./local.js" import does not.
test("JS scan flags remote imports / importScripts", async () => {
  assert.ok(
    types(`import x from "https://cdn/m.js";`).includes("remote-import")
  );
  assert.ok(
    types(`const m = await import("https://cdn/m.js");`).includes(
      "remote-import"
    )
  );
  assert.ok(
    types(`importScripts("https://cdn/w.js");`).includes("remote-importscripts")
  );
  assert.ok(!types(`import x from "./local.js";`).includes("remote-import"));
});

// Dynamic-code sinks are detected: eval (eval), new Function and bare Function()
// (function-constructor), and setTimeout with a string body (string-timer),
// but setTimeout with an arrow function is not a string-timer.
test("JS scan flags eval / Function / string timers", async () => {
  assert.ok(types(`eval("x");`).includes("eval"));
  assert.ok(
    types(`const f = new Function("return 1");`).includes(
      "function-constructor"
    )
  );
  assert.ok(types(`Function("return 1")();`).includes("function-constructor"));
  assert.ok(types(`setTimeout("doThing()", 10);`).includes("string-timer"));
  assert.ok(
    !types(`setTimeout(() => doThing(), 10);`).includes("string-timer")
  );
});

// getEvalScan reports dynamic-execution hits only for code OUTSIDE the pure
// WebExtension tree. A WebExtension file (here the manifest.json's background entry)
// cannot run eval & friends without a permissive CSP - reported separately by
// csp-unsafe-* - so its hits are dropped. A non-WebExtension file (here an
// unreferenced privileged-style file, outside the tree) keeps all four hit types,
// including the ambiguous fetch().then(eval) that feeds remote-eval.
test("getEvalScan scopes hits to non-WebExtension files", async () => {
  const dyn =
    `eval("x");\n` +
    `const f = new Function("return 1");\n` +
    `setTimeout("doThing()", 0);\n` +
    `fetch(u).then((r) => r.text()).then(eval);\n`;
  const ctx = fakeCtx(
    { "bg.js": dyn, "exp.js": dyn },
    {
      manifest_version: 3,
      name: "x",
      version: "1",
      background: { scripts: ["bg.js"] },
    }
  );
  const hits = (await getEvalScan(withManifest(ctx))).hits;
  // Every hit is from the non-WebExtension file. The WebExtension file is exempt.
  assert.ok(hits.length > 0);
  assert.ok(
    hits.every((h) => h.file === "exp.js"),
    JSON.stringify(hits)
  );
  // All four hit types survive (the three deterministic checks + remote-eval's).
  const seen = new Set(hits.map((h) => h.type));
  for (const t of [
    "eval",
    "function-constructor",
    "string-timer",
    "ambiguous-fetch-eval",
  ]) {
    assert.ok(seen.has(t), `missing hit type ${t}`);
  }
});

// Assigning a literal remote URL to a created script element's .src is detected
// as remote-script-src (dynamic injection of remote code at runtime).
test("JS scan flags runtime script injection with a literal remote src", async () => {
  const t = types(
    `const s = document.createElement("script"); s.src = "https://cdn/x.js";`
  );
  assert.ok(t.includes("remote-script-src"));
});

// A src the browser still loads from the network with a single slash is remote.
test("JS scan flags a script src with a loosely spelled remote scheme", () => {
  const t = types(
    `const s = document.createElement("script"); s.src = "https:/evil.example/x.js";`
  );
  assert.ok(t.includes("remote-script-src"));
});

// A remote <script> inside an HTML string passed to document.write/innerHTML is
// flagged remote-script-html, including when an attribute value contains '>'
// (an AST/HTML parse case a regex cannot see). A local src is not flagged.
test("JS scan detects a remote script in injected HTML, even with '>' in an attr", async () => {
  assert.ok(
    types(
      `document.write('<script src="https://cdn.example.com/x.js"></script>');`
    ).includes("remote-script-html")
  );
  // '>' inside data-x would truncate a regex match. The HTML parse reads the tag whole.
  assert.ok(
    types(
      `el.innerHTML = '<script data-x="a>b" src="https://cdn.example.com/x.js">';`
    ).includes("remote-script-html")
  );
  assert.ok(
    !types(`document.write('<script src="local.js"></script>');`).includes(
      "remote-script-html"
    )
  );
});

// Non-literal sinks where the URL/code cannot be resolved statically (computed
// import(), computed script .src, fetch().then(eval)) are surfaced as ambiguous-*
// hits so a human can review them rather than being silently dropped.
test("JS scan reports ambiguous (non-literal) cases for review", async () => {
  assert.ok(
    types(`const u = base + path; import(u);`).includes("ambiguous-import")
  );
  assert.ok(
    types(
      `const s = document.createElement("script"); s.src = host + "/x.js";`
    ).includes("ambiguous-script-src")
  );
  assert.ok(
    types(`fetch(u).then(r => r.text()).then(eval);`).includes(
      "ambiguous-fetch-eval"
    )
  );
});

// getURL resolves its argument against the extension's moz-extension:// base, so a
// resource loaded through it with a fully-static RELATIVE argument - dynamic
// import(), importScripts(), or a script element's src - is a local reference,
// never remote/ambiguous. A relative literal or an uninterpolated template both
// resolve, as do the deprecated extension.getURL alias and an aliased /
// feature-detected API root (via the shared api-base index).
test("JS scan treats getURL(<relative>) resources as local, not remote/ambiguous", async () => {
  const clean = (code) => {
    const t = types(code);
    assert.ok(
      !t.some((x) => x.startsWith("remote-") || x.startsWith("ambiguous-")),
      `${code} -> ${JSON.stringify(t)}`
    );
  };
  // import() / importScripts() / script.src, each via getURL with a relative arg.
  clean(`import(browser.runtime.getURL("popup.js"));`);
  clean(`importScripts(browser.runtime.getURL("worker.js"));`);
  clean(
    `const s = document.createElement("script"); s.src = browser.runtime.getURL("inject.js");`
  );
  clean(
    `const s = document.createElement("script"); s.setAttribute("src", browser.runtime.getURL("inject.js"));`
  );
  // An uninterpolated template literal argument is fully static -> resolved local.
  clean("import(browser.runtime.getURL(`popup.js`));");
  // The deprecated MV2 alias and the chrome/messenger roots resolve the same way.
  clean(`import(chrome.extension.getURL("popup.js"));`);
  clean(`importScripts(messenger.runtime.getURL("worker.js"));`);
  // A captured/feature-detected root is resolved through the api-base index.
  clean(`const rt = browser.runtime; import(rt.getURL("popup.js"));`);
  clean(
    `const api = messenger || browser; import(api.runtime.getURL("popup.js"));`
  );
});

// A resource URL is commonly parked in a variable before it is loaded
// (`const u = getURL("a.js"); import(u)`). That one-step indirection resolves
// through the shared local-URL variable index, so the variable form classifies
// exactly like the inline call - local when the argument is relative, and still
// REMOTE when it is absolute, so the indirection masks nothing. A reassigned
// binding cannot be proven, so it stays ambiguous.
test("JS scan resolves a getURL result held in a variable, like the inline call", async () => {
  const clean = (code) => {
    const t = types(code);
    assert.ok(
      !t.some((x) => x.startsWith("remote-") || x.startsWith("ambiguous-")),
      `${code} -> ${JSON.stringify(t)}`
    );
  };
  clean(`const u = browser.runtime.getURL("popup.js"); import(u);`);
  clean(`const u = browser.runtime.getURL("worker.js"); importScripts(u);`);
  clean(
    `const u = browser.runtime.getURL("inject.js"); const s = document.createElement("script"); s.src = u;`
  );
  // An ABSOLUTE argument keeps its remote class through the variable.
  assert.ok(
    types(
      `const u = browser.runtime.getURL("https://evil.com/x.js"); import(u);`
    ).includes("remote-import")
  );
  // Reassigned -> the binding is not provably the getURL result.
  assert.ok(
    types(
      `let u = browser.runtime.getURL("popup.js"); u = "https://evil.com/x.js"; import(u);`
    ).includes("ambiguous-import")
  );
});

// A conditional argument can take either arm at runtime, so a reference is judged
// on ALL of them and the gravest one governs: an absolute URL in any arm is
// reported remote rather than hidden behind a local-looking sibling. The arms are
// read wherever they sit - standalone, nested for a third choice, inside a
// concatenation, and whether the call is inline or held in a variable.
test("JS scan judges every arm of a conditional getURL argument", async () => {
  const remote = (code, type) =>
    assert.ok(
      types(code).includes(type),
      `${code} -> ${JSON.stringify(types(code))}`
    );

  remote(
    `import(browser.runtime.getURL(c ? "popup.js" : "https://evil.com/x.js"));`,
    "remote-import"
  );
  remote(
    `const u = browser.runtime.getURL(c ? "popup.js" : "https://evil.com/x.js"); import(u);`,
    "remote-import"
  );
  remote(
    `import(browser.runtime.getURL(c ? "a.js" : d ? "b.js" : "https://evil.com/x.js"));`,
    "remote-import"
  );
  remote(
    `const u = browser.runtime.getURL((c ? "popup" : "https://evil.com/x") + ".js"); const s = document.createElement("script"); s.src = u;`,
    "remote-script-src"
  );
  remote(
    `const s = document.createElement("script"); s.src = browser.runtime.getURL(c ? "a.js" : "https://evil.com/x.js");`,
    "remote-script-src"
  );
  // Arms that are all relative are all local: resolving every arm must not cost
  // the clean case a finding.
  const benign = types(
    `import(browser.runtime.getURL(dark ? "dark.js" : "light.js"));`
  );
  assert.deepEqual(benign, [], JSON.stringify(benign));
});

// getURL does NOT make a reference unconditionally local: an ABSOLUTE or
// protocol-relative argument escapes the extension origin (getURL("https://x") ->
// "https://x"), so it must still be flagged remote - a remote/exfil URL wrapped in
// getURL is not masked. A getURL argument that cannot be resolved statically stays
// ambiguous (the result cannot be proven local).
test("JS scan flags getURL(<absolute>) as remote, keeps dynamic-arg getURL ambiguous", async () => {
  assert.ok(
    types(`import(browser.runtime.getURL("https://evil.com/x.js"));`).includes(
      "remote-import"
    )
  );
  assert.ok(
    types(`import(browser.runtime.getURL("//evil.com/x.js"));`).includes(
      "remote-import"
    )
  );
  assert.ok(
    types(
      `const s = document.createElement("script"); s.src = browser.runtime.getURL("https://evil.com/x.js");`
    ).includes("remote-script-src")
  );
  // A fully computed argument (variable prefix) cannot be proven local -> ambiguous.
  assert.ok(
    types(`import(browser.runtime.getURL(feature + ".js"));`).includes(
      "ambiguous-import"
    )
  );
});

// Over-suppression guards: getURL resolution must NOT swallow genuinely remote or
// unresolvable references, nor a getURL that is not the real API method (a bare
// call, a method on some other object, or a shadowed API-root binding).
test("JS scan getURL resolution does not over-suppress", async () => {
  // Real remote / dynamic references still fire.
  assert.ok(types(`import("https://cdn/m.js");`).includes("remote-import"));
  assert.ok(types(`import(base + "/x.js");`).includes("ambiguous-import"));
  // A bare getURL (not rooted at an API object) is unresolvable -> ambiguous.
  assert.ok(types(`import(getURL("x.js"));`).includes("ambiguous-import"));
  // getURL on an unrelated object is not the API method.
  assert.ok(
    types(`import(myObj.getURL("x.js"));`).includes("ambiguous-import")
  );
  // A shadowed API-root binding (function param) is not the global -> ambiguous.
  assert.ok(
    types(
      `function f(browser){ import(browser.runtime.getURL("x.js")); }`
    ).includes("ambiguous-import")
  );
});

// eval-family sinks still flag when accessed via window/globalThis/self
// (window.eval, self.importScripts, window.setTimeout string, new window.Function),
// but an eval method on a non-global object and a non-string global timer do not.
test("JS scan flags eval-family sinks reached via a global object", async () => {
  assert.ok(types(`window.eval("x");`).includes("eval"));
  assert.ok(types(`globalThis.eval("x");`).includes("eval"));
  assert.ok(
    types(`self.importScripts("https://cdn/w.js");`).includes(
      "remote-importscripts"
    )
  );
  assert.ok(
    types(`window.setTimeout("doThing()", 10);`).includes("string-timer")
  );
  assert.ok(
    types(`new window.Function("return 1");`).includes("function-constructor")
  );
  // A method named eval on a non-global object must NOT be flagged.
  assert.ok(!types(`myInterpreter.eval("x");`).includes("eval"));
  // A non-string global timer is fine.
  assert.ok(
    !types(`window.setTimeout(() => doThing(), 10);`).includes("string-timer")
  );
});

// The same eval-family sinks accessed via a BRACKETED string property on a global
// (globalThis["eval"], window["Function"]) are the same sinks - a common way to hide
// them (provider_for_google_calendar used globalThis["eval"] over hex-escaped data).
test("JS scan flags eval-family sinks reached via bracketed global access", async () => {
  assert.ok(types(`globalThis["eval"]("x");`).includes("eval"));
  assert.ok(types(`window["eval"]("x");`).includes("eval"));
  assert.ok(
    types(`window["Function"]("return 1")();`).includes("function-constructor")
  );
  assert.ok(
    types(`new globalThis["Function"]("return 1");`).includes(
      "function-constructor"
    )
  );
  assert.ok(
    types(`self["importScripts"]("https://cdn/w.js");`).includes(
      "remote-importscripts"
    )
  );
  // Gating preserved: a bracketed "eval" on a NON-global object is not a sink.
  assert.ok(!types(`myInterpreter["eval"]("x");`).includes("eval"));
});

// The rest of the code-string sinks: setInterval like setTimeout, a static template
// body like a string, and a fetched body handed to Function like one handed to eval.
test("JS scan flags every code-string timer and a then(Function)", async () => {
  assert.ok(types(`setInterval("tick()", 10);`).includes("string-timer"));
  assert.ok(types("setTimeout(`tick()`, 10);").includes("string-timer"));
  assert.ok(
    types(`fetch(u).then((r) => r.text()).then(Function);`).includes(
      "ambiguous-fetch-eval"
    )
  );
});

// Every way to inject a remote <script> as HTML is the same sink as document.write,
// and a module re-exported from a remote URL is loaded like an imported one.
test("JS scan flags remote script HTML and re-exports through every API", async () => {
  const tag = `'<script src="https://cdn.example.com/x.js"></script>'`;
  for (const code of [
    `document.writeln(${tag});`,
    `el.outerHTML = ${tag};`,
    `el.insertAdjacentHTML("beforeend", ${tag});`,
  ]) {
    assert.ok(types(code).includes("remote-script-html"), code);
  }
  for (const code of [
    `export * from "https://cdn.example.com/m.js";`,
    `export { a } from "https://cdn.example.com/m.js";`,
  ]) {
    assert.ok(types(code).includes("remote-import"), code);
  }
});

// A script element's src set through setAttribute is judged like an assigned one, and an
// inline data: payload is reported embedded.
test("JS scan flags setAttribute src and embedded script src", async () => {
  const el = `const s = document.createElement("script");`;
  assert.ok(
    types(
      `${el} s.setAttribute("src", "https://cdn.example.com/x.js");`
    ).includes("remote-script-src")
  );
  assert.ok(
    types(`${el} s.src = "data:text/javascript,alert(1)";`).includes(
      "embedded-script-src"
    )
  );
});

// WebAssembly bytes: a literal remote URL is a finding in either form the WebAssembly scan
// follows, and bytes it cannot place are a case for a reader to trace. The CSP does not stop
// remote bytes. Bytes written into the code are no remote-code question.
test("remote-resources reports remote WebAssembly bytes and escalates unplaced ones", async () => {
  const ctx = fakeCtx(
    {
      "bg.js": [
        'WebAssembly.compileStreaming(fetch("https://cdn.example.com/m.wasm"));',
        'const r = await fetch("https://cdn.example.com/n.wasm");',
        "WebAssembly.instantiate(await r.arrayBuffer(), {});",
        'WebAssembly.instantiate(await (await fetch(["https://cdn", "example", "com"].join(".") + "/o.wasm")).arrayBuffer(), {});',
        "WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), {});",
        // A full URL keeps its host inside getURL() and new URL(…, import.meta.url).
        'WebAssembly.instantiateStreaming(fetch(browser.runtime.getURL("https://cdn.example.com/g.wasm")));',
        'WebAssembly.instantiateStreaming(fetch(new URL("https://cdn.example.com/u.wasm", import.meta.url)));',
      ].join("\n"),
    },
    { manifest_version: 3, name: "x", version: "1" }
  );
  const { findings, escalations } = await remoteScript.run(withManifest(ctx));
  assert.deepEqual(
    findings.map((f) => [f.loc.line, f.item]),
    [
      [1, "https://cdn.example.com/m.wasm"],
      [3, "https://cdn.example.com/n.wasm"],
      [6, "https://cdn.example.com/g.wasm"],
      [7, "https://cdn.example.com/u.wasm"],
    ]
  );
  assert.deepEqual(
    escalations.map((e) => e.loc.line),
    [4]
  );
});

// Experiment code is read as any other code: a remote module fetched there is a finding too.
test("remote-resources reports remote WebAssembly bytes in Experiment code", async () => {
  const ctx = fakeCtx(
    {
      "bg.js": "browser.tally.count();",
      "api/impl.js":
        'WebAssembly.compileStreaming(fetch("https://cdn.example.com/m.wasm"));',
      "api/schema.json": "[]",
    },
    {
      manifest_version: 2,
      name: "x",
      version: "1",
      background: { scripts: ["bg.js"] },
      experiment_apis: {
        tally: {
          schema: "api/schema.json",
          parent: {
            scopes: ["addon_parent"],
            paths: [["tally"]],
            script: "api/impl.js",
          },
        },
      },
    }
  );
  const { findings } = await remoteScript.run(withManifest(ctx));
  assert.deepEqual(
    findings.map((f) => [f.file, f.item]),
    [["api/impl.js", "https://cdn.example.com/m.wasm"]]
  );
});

// A trusted library's own code is skipped, as the JS lane skips it.
test("remote-resources skips WebAssembly in a trusted library's own code", async () => {
  const ctx = fakeCtx(
    {
      "lib/glue.js": [
        'WebAssembly.compileStreaming(fetch("https://cdn.example.com/m.wasm"));',
        "WebAssembly.instantiate(bytes, {});",
      ].join("\n"),
    },
    { manifest_version: 3, name: "x", version: "1" },
    undefined,
    { nonAuthored: new Set(["lib/glue.js"]), untrusted: [], wasm: [] }
  );
  const { findings, escalations } = await remoteScript.run(withManifest(ctx));
  assert.deepEqual([findings, escalations], [[], []]);
});

// rel is parsed as space-separated tokens: "alternate stylesheet" matches via
// its stylesheet token, but "stylesheet-x" and "x-preload" are single non-keyword
// tokens and must not match, so only one remote css ref is reported.
test("HTML scan matches rel by whitespace token, not substring", async () => {
  const refs = scanHtmlRemoteRefs(
    `<link rel="alternate stylesheet" href="https://cdn/a.css">
         <link rel="stylesheet-x" href="https://cdn/b.css">
         <link rel="x-preload" as="script" href="https://cdn/c.js">`
  );
  const remote = refs.filter((r) => r.klass.remote);
  // Only the real "stylesheet" token counts. "stylesheet-x"/"x-preload" are
  // single non-keyword tokens and must not match.
  assert.equal(remote.length, 1);
  assert.equal(remote[0].kind, REF_KIND.CSS);
  assert.equal(remote[0].url, "https://cdn/a.css");
});

// ---- HTML preload links ----
// modulepreload and preload as=script count as remote script sources, preload
// as=style as css, while rel=icon and rel=preconnect are not code sources and
// are ignored.
test("HTML scan flags remote module/script preload links", async () => {
  const refs = scanHtmlRemoteRefs(
    `<link rel="modulepreload" href="https://cdn/m.js">
         <link rel="preload" as="script" href="https://cdn/s.js">
         <link rel="preload" as="style" href="https://cdn/s.css">
         <link rel="icon" href="https://cdn/favicon.ico">
         <link rel="preconnect" href="https://cdn">`
  );
  const remote = refs.filter((r) => r.klass.remote);
  // modulepreload + preload-as-script => script, preload-as-style => css.
  // icon / preconnect are not sources and must be ignored.
  assert.equal(remote.filter((r) => r.kind.css).length, 1);
  assert.equal(remote.filter((r) => r.kind.script).length, 2);
});

// ---- check + manifest.json CSP ----
function fakeCtx(files, manifest, vendor, bundled) {
  const map = new Map();
  for (const [k, v] of Object.entries(files)) {
    map.set(k, Buffer.from(v));
  }
  const jsSources = [];
  for (const [file, v] of Object.entries(files)) {
    if (file.endsWith(".js")) {
      jsSources.push({ file, code: v, lineOffset: 0, inline: false });
    }
  }
  return {
    artifact: { files: map, manifest: manifestOf(manifest), vendor, bundled },
    jsSources: parsed(jsSources),
    options: {},
  };
}

// A manifest.json CSP with 'unsafe-eval' and 'unsafe-inline' yields two findings
// (severity left to the registry stamp), whereas 'wasm-unsafe-eval' is
// permitted and produces none.
test("csp-unsafe-eval / csp-unsafe-inline flag the CSP, allow wasm-unsafe-eval", async () => {
  const bad = fakeCtx(
    {},
    {
      content_security_policy: {
        extension_pages: "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
      },
    }
  );
  assert.equal((await cspUnsafeEval.run(withManifest(bad))).findings.length, 1);
  assert.equal(
    (await cspUnsafeInline.run(withManifest(bad))).findings.length,
    1
  );

  const ok = fakeCtx(
    {},
    { content_security_policy: "script-src 'self' 'wasm-unsafe-eval'" }
  );
  assert.equal((await cspUnsafeEval.run(withManifest(ok))).findings.length, 0);
  assert.equal(
    (await cspUnsafeInline.run(withManifest(ok))).findings.length,
    0
  );

  // Both findings anchor on the content_security_policy line of the manifest.json text, so the
  // record is built over THOSE bytes - the line the reviewer opens is a fact about the
  // file as submitted, not about a re-serialization of the parse.
  const locatedText =
    '{\n  "manifest_version": 3,\n' +
    "  \"content_security_policy\": { \"extension_pages\": \"script-src 'self' 'unsafe-eval' 'unsafe-inline'\" }\n}\n";
  const located = {
    artifact: {
      files: new Map([["manifest.json", Buffer.from(locatedText)]]),
      manifest: manifestOf(JSON.parse(locatedText), locatedText),
    },
    jsSources: [],
    options: {},
  };
  assert.equal(
    (await cspUnsafeEval.run(withManifest(located))).findings[0].loc.line,
    3
  );
  assert.equal(
    (await cspUnsafeInline.run(withManifest(located))).findings[0].loc.line,
    3
  );
});

// A local scheme a script or worker may come from is one finding per scheme, at the
// content_security_policy line, the scheme as its item. A clean policy gives none.
test("csp-local-script-source flags blob: and the other local schemes", async () => {
  const bad = fakeCtx(
    {},
    {
      manifest_version: 2,
      content_security_policy:
        "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:",
    }
  );
  assert.deepEqual(
    (await cspLocalScriptSource.run(withManifest(bad))).findings.map(
      (f) => f.item
    ),
    ["blob:"]
  );
  const ok = fakeCtx(
    {},
    { content_security_policy: "script-src 'self' 'wasm-unsafe-eval'" }
  );
  assert.deepEqual(
    (await cspLocalScriptSource.run(withManifest(ok))).findings,
    []
  );
});

// A remote host allowed in the CSP script-src directive is flagged with a
// "remote script source" message, since it permits loading off-package code.
test("remote-resources flags a remote CSP script-src host", async () => {
  const { findings } = await remoteScript.run(
    withManifest(
      fakeCtx(
        {},
        { content_security_policy: "script-src 'self' https://cdn.example.com" }
      )
    )
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0].item, /cdn\.example\.com/); // the host is the subject (item)
});

// A sandbox policy allows eval but no remote code: csp-unsafe-eval stays silent on it,
// and remote-resources reports its remote host on the sandbox policy's own line, in the
// MV2 sandbox.content_security_policy as in the MV3 sandbox key.
test("a sandbox policy: eval allowed, its remote host reported at its line", async () => {
  const at = async (text) => {
    const ctx = {
      artifact: {
        files: new Map([["manifest.json", Buffer.from(text)]]),
        manifest: manifestOf(JSON.parse(text), text),
      },
      jsSources: [],
      options: {},
    };
    return {
      evalFindings: (await cspUnsafeEval.run(withManifest(ctx))).findings,
      remote: (await remoteScript.run(withManifest(ctx))).findings,
    };
  };
  const mv2 = await at(
    '{\n  "manifest_version": 2,\n  "sandbox": {\n    "pages": ["s.html"],\n' +
      "    \"content_security_policy\": \"sandbox allow-scripts; script-src 'self' 'unsafe-eval' https://cdn.example.com\"\n  }\n}\n"
  );
  assert.equal(mv2.evalFindings.length, 0);
  assert.deepEqual(
    mv2.remote.map((f) => [f.item, f.loc.line]),
    [["https://cdn.example.com", 5]]
  );
  const mv3 = await at(
    '{\n  "manifest_version": 3,\n  "content_security_policy": {\n    "extension_pages": "script-src \'self\'",\n' +
      "    \"sandbox\": \"sandbox allow-scripts; script-src 'self' 'unsafe-eval' https://cdn.example.com\"\n  }\n}\n"
  );
  assert.equal(mv3.evalFindings.length, 0);
  assert.deepEqual(
    mv3.remote.map((f) => [f.item, f.loc.line]),
    [["https://cdn.example.com", 5]]
  );
});

// A clean fully-bundled add-on (local JS, no remote CSP or eval) produces zero
// findings from both checks - the negative/no-false-positive baseline.
test("remote-resources + eval checks: no findings for a clean bundled add-on", async () => {
  const ctx = fakeCtx(
    { "bg.js": "browser.runtime.onInstalled.addListener(() => {});\n" },
    { manifest_version: 3, name: "x", version: "1" }
  );
  assert.equal((await remoteScript.run(withManifest(ctx))).findings.length, 0);
  // no undecidable sites -> nothing escalated either
  assert.deepEqual((await remoteScript.run(withManifest(ctx))).escalations, []);
  assert.equal((await evalCall.run(withManifest(ctx))).findings.length, 0);
  const re = await remoteEval.run(withManifest(ctx));
  assert.equal(re.findings.length, 0);
  assert.deepEqual(re.escalations, []);
});

// ---- investigation notes (ctx.note) ----
// Each scanned site is narrated to the feed via ctx.note with its per-site
// verdict, regardless of the finding (the orchestrator gates/captures the feed).

test("eval checks note each dynamic-code site and the CSP, with verdicts", async () => {
  const ctx = fakeCtx(
    { "bg.js": `eval("x"); fetch(u).then(eval);` },
    {
      content_security_policy: {
        extension_pages: "script-src 'self' 'unsafe-eval'",
      },
    }
  );
  const notes = [];
  ctx.note = (at, item, verdict) =>
    notes.push({ file: at.file, item, verdict });
  (await evalCall.run(withManifest(ctx))).findings;
  await remoteEval.run(withManifest(ctx));
  (await cspUnsafeEval.run(withManifest(ctx))).findings;
  assert.ok(
    notes.some((n) => n.item === "eval()" && n.verdict === VERDICT.FAIL)
  );
  assert.ok(
    notes.some((n) => /fetch/.test(n.item) && n.verdict === VERDICT.UNSURE)
  );
  assert.ok(
    notes.some((n) => n.file === "manifest.json" && n.verdict === VERDICT.FAIL)
  );
});

test("remote-resources notes remote (fail), local code (pass) and ambiguous (unsure)", async () => {
  const ctx = fakeCtx(
    {
      "popup.html":
        '<script src="https://cdn/x.js"></script><script src="local.js"></script>',
      "bg.js": "const u = base + p; import(u);",
    },
    { manifest_version: 3, name: "x", version: "1" }
  );
  const notes = [];
  ctx.note = (at, item, verdict) => notes.push({ item, verdict });
  await remoteScript.run(withManifest(ctx));
  assert.ok(
    notes.some((n) => /cdn/.test(n.item) && n.verdict === VERDICT.FAIL)
  );
  assert.ok(
    notes.some((n) => /local\.js/.test(n.item) && n.verdict === VERDICT.PASS)
  );
  assert.ok(notes.some((n) => n.verdict === VERDICT.UNSURE));
});

// The feed line: a padded [verdict] tag aligning the file column, then
// file:line - item (file alone when no line is known).
test("formatNote renders a padded verdict tag and the site", async () => {
  // The note is unindented - runChecks prints it at the feed's DETAIL level.
  assert.equal(
    formatNote("bg.js", { line: 4 }, "fetch x", VERDICT.FAIL),
    "• [fail]    bg.js:4 - fetch x"
  );
  assert.equal(
    formatNote("manifest.json", null, "CSP 'unsafe-eval'", VERDICT.UNSURE),
    "• [unsure]  manifest.json - CSP 'unsafe-eval'"
  );
  // The widest tag, [skipped], sets the column. The others pad to align to it.
  assert.equal(
    formatNote("manifest.json", null, "not an Experiment", VERDICT.SKIPPED),
    "• [skipped] manifest.json - not an Experiment"
  );
  // The verdict is an enforced contract: a non-VERDICT (here a raw string) is a
  // programmer error.
  assert.throws(() => formatNote("f.js", null, "x", "nope"), /VERDICT/);
  // An artifact label (SCA review) prefixes the site. "" (XPI review) adds nothing.
  assert.equal(
    formatNote("bg.js", { line: 4 }, "fetch x", VERDICT.FAIL, "SCA"),
    "• [fail]    [SCA] bg.js:4 - fetch x"
  );
  assert.equal(
    formatNote("bg.js", { line: 4 }, "fetch x", VERDICT.FAIL, ""),
    "• [fail]    bg.js:4 - fetch x"
  );
});

// ---- verified vendored files: the vendored-remote-resources lane ----
// A remote @import inside a file whose content matched a published upstream release is
// that release's own line. It is not dropped (a reviewer still sees it) and not a finding
// (it is not the developer's line): it is a SEPARATE check, because it asks a separate
// question - whether shipping that release here is acceptable, which is a person's call.
// Both checks read one shared scan, so remote-resources must stay silent on these.
const VENDORED_CSS = {
  "lib/x.css": `@import url("https://fonts.example/f.css");`,
};
const UPSTREAM = "https://cdn.example/x@1.0.0/x.css";
const verified = (path = "lib/x.css") => ({
  set: new Set([path]),
  results: [{ path, source: UPSTREAM, outcome: "verified" }],
});

test("vendored-remote-resources sends a remote load in a VERIFIED vendored file to a person", async () => {
  const ctx = withManifest(
    fakeCtx(VENDORED_CSS, { manifest_version: 3 }, verified())
  );
  // The developer's-own-code check says nothing about it: not its question.
  const own = await remoteScript.run(ctx);
  assert.deepEqual(own.findings, []);
  assert.deepEqual(own.escalations, []);
  const out = await vendoredRemote.run(ctx);
  assert.deepEqual(out.findings, []);
  assert.equal(out.escalations.length, 1);
  const [e] = out.escalations;
  assert.equal(e.file, "lib/x.css");
  assert.equal(e.hint, UPSTREAM); // which release it was matched against
  // The subject is the WHOLE url, as the finding lane reports it - the reviewer is
  // asked to judge where this points, so it must not reach the report truncated the
  // way the feed note is.
  assert.equal(e.item, "https://fonts.example/f.css");
});

// A definite remote load in HTML takes the same route as one in CSS.
test("vendored-remote-resources routes a remote <script> in a verified file the same way", async () => {
  const ctx = withManifest(
    fakeCtx(
      { "lib/x.html": `<script src="https://cdn.example/evil.js"></script>` },
      { manifest_version: 3 },
      verified("lib/x.html")
    )
  );
  assert.deepEqual((await remoteScript.run(ctx)).findings, []);
  assert.deepEqual(
    (await vendoredRemote.run(ctx)).escalations.map((e) => e.item),
    ["https://cdn.example/evil.js"]
  );
});

// The distinction is the CONTENT MATCH, not the declaration: every other outcome
// leaves the file reviewed as the developer's own code (applyUnverifiedVendor), so
// its remote loads stay findings. Without this the feature would exempt any declared
// file, which is exactly what a declaration must never buy.
test("remote-resources still flags a remote load in a declared but unverified file", async () => {
  for (const outcome of ["modified", "not-popular", "unfetchable", "no-url"]) {
    const ctx = fakeCtx(
      VENDORED_CSS,
      { manifest_version: 3 },
      {
        set: new Set(["lib/x.css"]),
        results: [{ path: "lib/x.css", source: UPSTREAM, outcome }],
      }
    );
    const out = await remoteScript.run(withManifest(ctx));
    assert.equal(out.findings.length, 1, outcome);
    assert.deepEqual(out.escalations, [], outcome);
  }
  // ... and a file with no vendor store at all (the SCA / undeclared case).
  const bare = fakeCtx(VENDORED_CSS, { manifest_version: 3 });
  assert.equal((await remoteScript.run(withManifest(bare))).findings.length, 1);
});

// A submission can say two contradictory things about one file - a not-popular FOLDER
// declaration covering it, plus its own declaration against a source that verifies.
// applyUnverifiedVendor DELETES the not-popular row, so the results alone no longer
// carry the contradiction. The untrusted list is what still remembers it. Reading
// only the results would tell the reviewer both "reviewed as authored code" and
// "matched upstream" about one file, with the exempting half winning.
test("remote-resources refuses the exemption for a file marked untrusted", async () => {
  const ctx = fakeCtx(VENDORED_CSS, { manifest_version: 3 }, verified(), {
    untrusted: [{ file: "lib/x.css", source: UPSTREAM, unreadable: false }],
  });
  const out = await remoteScript.run(withManifest(ctx));
  assert.equal(out.findings.length, 1);
  assert.deepEqual(out.escalations, []);
});

// An undecidable site in a verified vendored file goes to the vendored lane too, not
// the developer's: the only thing resolving it could do is produce a finding this file is
// exempt from, so the undecidable question is not asked about it at all.
test("an undecidable site in a verified vendored file asks the other question too", async () => {
  const ctx = withManifest(
    fakeCtx(
      { "lib/x.html": `<script src="data:text/javascript,alert(1)"></script>` },
      { manifest_version: 3 },
      verified("lib/x.html")
    )
  );
  // Not asked as "is this remote?" - resolving it could only produce a finding this
  // file is exempt from - so remote-resources does not raise it at all.
  assert.deepEqual((await remoteScript.run(ctx)).escalations, []);
  assert.equal((await vendoredRemote.run(ctx)).escalations.length, 1);
});

// The scanners can report one site twice. The findings lane dedupes, and a reviewer
// should be asked once too.
test("vendored-remote-resources dedupes its escalations like the findings", async () => {
  const dup = `<link rel="stylesheet" href="https://cdn.example/a.css"><link rel="stylesheet" href="https://cdn.example/a.css">`;
  const ctx = fakeCtx(
    { "lib/x.html": dup },
    { manifest_version: 3 },
    verified("lib/x.html")
  );
  assert.equal(
    (await vendoredRemote.run(withManifest(ctx))).escalations.length,
    1
  );
});
