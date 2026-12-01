// Finds where a script runs WebAssembly: every call that compiles or instantiates a module
// (`WebAssembly.instantiate`, `instantiateStreaming`, `compile`, `compileStreaming`) and
// every `new WebAssembly.Module` / `new WebAssembly.Instance`. The object is matched as the
// global `WebAssembly`, or as a property of `globalThis`, `self` or `window`.
//
// A site carries what the call is, its import object as written (what a module can reach
// outside its own memory is exactly what that object hands it), and where the bytes it is
// handed come from, as far as the code says so without running:
//   - `name`: a module file named by a literal - `fetch("x.wasm")`,
//     `fetch(runtime.getURL("x.wasm"))`, `new URL("x.wasm", import.meta.url)`, or the
//     `arrayBuffer()` of such a fetch - kept as its file name alone: the folders around it
//     and a query or fragment say nothing a match needs.
//   - `code`: bytes written into the code - an array of numbers, or a string holding a
//     module in base64 (it starts "AGFzbQ", the module's magic bytes).
//   - `module`: a module compiled elsewhere (`new WebAssembly.Instance` always is one), whose
//     bytes are judged where they were compiled.
//   - `remote`: the fetch of a literal remote URL, in any of the forms above, or the
//     `arrayBuffer()` of one, kept whole: remote code, which remote-resources reports
//     (src/lib/remote-refs.js). A full URL keeps its host inside `getURL()` and
//     `new URL(…, import.meta.url)` too, so it is never a file of the add-on.
//   - null: anything else, bytes the scan cannot place.
// A one-step `const` binding is followed for each.
//
// Belongs here: matching the call shapes, and reading where their bytes come from. Does NOT
// belong here: the non-authored skip that decides WHICH files are scanned (->
// src/lib/bundled.js), which file a name matches or whether a module is trusted (->
// src/checks/rules/wasm-module.js, wasm-runtime-code.js), authored wording / severity (->
// assets/registry.yaml). Babel access goes through src/parse/ast.js.

import {
  parseJs,
  traverse,
  nodeLoc,
  isMemberLike,
  memberPropName,
  srcText,
  staticPathOf,
} from "./ast.js";
import { classifyUrl, urlText, writtenScheme } from "../scan/url.js";

/** The `WebAssembly` functions that compile or instantiate a module, by the position of
 *  their import object (null where they take none). Each takes its bytes first. */
const CALLS = new Map([
  ["instantiate", 1],
  ["instantiateStreaming", 1],
  ["compile", null],
  ["compileStreaming", null],
]);

/** The `WebAssembly` constructors that make a module or an instance, by the position of
 *  their import object (null where they take none). Each takes its bytes, or the compiled
 *  module, first. */
const CONSTRUCTORS = new Map([
  ["Module", null],
  ["Instance", 1],
]);

/** The globals a script can reach `WebAssembly` through as a property. */
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "window"]);

/** The namespaces an extension reaches `runtime.getURL` through. */
const API_ROOTS = new Set(["browser", "chrome", "messenger"]);

/** How far a `const` binding is followed before the bytes count as unplaced. */
const MAX_BINDING_STEPS = 3;

/**
 * Whether a node is the `WebAssembly` object: the global itself, or a property of one of
 * the global objects.
 * @param {import("./ast.js").AstNode} node
 * @returns {boolean}
 */
function isWebAssembly(node) {
  if (node?.type === "Identifier") {
    return node.name === "WebAssembly";
  }
  return (
    isMemberLike(node) &&
    node.object?.type === "Identifier" &&
    GLOBAL_OBJECTS.has(node.object.name) &&
    memberPropName(node) === "WebAssembly"
  );
}

/**
 * The site a callee names, or null: `WebAssembly.<name>` where `name` is one of `names`.
 * @param {import("./ast.js").AstNode} callee
 * @param {Map<string, ?number>} names
 * @returns {?string}
 */
function siteName(callee, names) {
  if (!isMemberLike(callee) || !isWebAssembly(callee.object)) {
    return null;
  }
  const name = memberPropName(callee);
  return names.has(name) ? name : null;
}

/**
 * The expression a node stands for once `await` and parentheses are taken off, and a
 * one-step `const` binding is followed.
 * @param {import("./ast.js").AstNode} node
 * @param {object} scope  The Babel scope the node sits in.
 * @param {number} steps  Bindings followed so far.
 * @returns {?import("./ast.js").AstNode}
 */
function unwrap(node, scope, steps = 0) {
  let cur = node;
  while (
    cur?.type === "AwaitExpression" ||
    cur?.type === "ParenthesizedExpression"
  ) {
    cur = cur.argument ?? cur.expression;
  }
  if (cur?.type === "Identifier" && steps < MAX_BINDING_STEPS) {
    const binding = scope.getBinding(cur.name);
    const init =
      binding?.constant && binding.path.isVariableDeclarator()
        ? binding.path.node.init
        : null;
    return init ? unwrap(init, binding.path.scope, steps + 1) : cur;
  }
  return cur;
}

/**
 * The callee's property name where a node calls a member (`x.arrayBuffer()`), or null.
 * @param {import("./ast.js").AstNode} node
 * @returns {?string}
 */
function calledMember(node) {
  return (node?.type === "CallExpression" ||
    node?.type === "OptionalCallExpression") &&
    isMemberLike(node.callee)
    ? memberPropName(node.callee)
    : null;
}

/**
 * Whether a node is `<browser|chrome|messenger>.runtime.getURL`.
 * @param {import("./ast.js").AstNode} callee
 * @returns {boolean}
 */
function isGetUrl(callee) {
  return (
    isMemberLike(callee) &&
    memberPropName(callee) === "getURL" &&
    isMemberLike(callee.object) &&
    memberPropName(callee.object) === "runtime" &&
    callee.object.object?.type === "Identifier" &&
    API_ROOTS.has(callee.object.object.name)
  );
}

/**
 * The file name a literal path or URL ends in, without a query or fragment.
 * @param {string} p
 * @returns {string}
 */
function fileNameOf(p) {
  return p.split(/[?#]/)[0].split("/").pop();
}

/**
 * The URL a URL expression names by a literal, in each form the scan follows: the literal
 * itself, `runtime.getURL("…")`, or `new URL("…", import.meta.url)`. Null for anything
 * else. The text is returned as written, so the caller judges a remote URL the same way in
 * all three.
 * @param {import("./ast.js").AstNode} node
 * @param {object} scope
 * @returns {?string}
 */
function urlOf(node, scope) {
  const url = unwrap(node, scope);
  const literal = staticPathOf(url);
  if (literal !== null) {
    return literal;
  }
  if (url?.type === "CallExpression" && isGetUrl(url.callee)) {
    return staticPathOf(url.arguments[0]);
  }
  if (
    url?.type === "NewExpression" &&
    url.callee.type === "Identifier" &&
    url.callee.name === "URL" &&
    url.arguments[1]?.type === "MemberExpression" &&
    url.arguments[1].object?.type === "MetaProperty"
  ) {
    return staticPathOf(url.arguments[0]);
  }
  return null;
}

/**
 * Whether a node holds a module's bytes written into the code: an array of numbers, or a
 * string holding a module in base64.
 * @param {import("./ast.js").AstNode} node
 * @returns {boolean}
 */
function holdsBytes(node) {
  let found = false;
  const visit = (n) => {
    if (found || !n || typeof n !== "object") {
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(visit);
      return;
    }
    if (
      n.type === "ArrayExpression" &&
      n.elements.length >= 8 &&
      n.elements.every((e) => e?.type === "NumericLiteral")
    ) {
      found = true;
      return;
    }
    if (n.type === "StringLiteral" && n.value.startsWith("AGFzbQ")) {
      found = true;
      return;
    }
    if (n.type === "TemplateLiteral") {
      found = n.quasis.some((q) => (q.value.cooked ?? "").startsWith("AGFzbQ"));
      return;
    }
    for (const key of Object.keys(n)) {
      if (key !== "loc" && key !== "start" && key !== "end") {
        visit(n[key]);
      }
    }
  };
  visit(node);
  return found;
}

/**
 * Whether a node is a module compiled elsewhere: `new WebAssembly.Module(...)` or
 * `WebAssembly.compile(...)` / `compileStreaming(...)`.
 * @param {import("./ast.js").AstNode} node
 * @returns {boolean}
 */
function isCompiled(node) {
  if (node?.type === "NewExpression") {
    return siteName(node.callee, CONSTRUCTORS) === "Module";
  }
  if (node?.type === "CallExpression") {
    const name = siteName(node.callee, CALLS);
    return name === "compile" || name === "compileStreaming";
  }
  return false;
}

/**
 * Where the bytes a site is handed come from (see the header).
 * @param {import("./ast.js").AstNode} arg  The site's first argument.
 * @param {object} scope
 * @returns {?({kind: "name", name: string} | {kind: "remote", url: string} |
 *   {kind: "code"} | {kind: "module"})}
 */
function bytesOf(arg, scope) {
  let node = unwrap(arg, scope);
  if (!node) {
    return null;
  }
  if (isCompiled(node)) {
    return { kind: "module" };
  }
  if (holdsBytes(node)) {
    return { kind: "code" };
  }
  // `(await fetch(p)).arrayBuffer()`: the bytes of what the fetch names.
  if (calledMember(node) === "arrayBuffer") {
    node = unwrap(node.callee.object, scope);
  }
  if (
    node?.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "fetch"
  ) {
    const url = urlOf(node.arguments[0], scope);
    if (url === null) {
      return null;
    }
    if (classifyUrl(url).remote) {
      return { kind: "remote", url };
    }
    // A URL with any other scheme (data:, blob:, moz-extension:) names no file of the add-on.
    // The scheme is read as the URL parser reads it, so a leading space or tab hides none.
    if (writtenScheme(url) !== null) {
      return null;
    }
    // The file name too, as the parser reads it: " x.wasm" loads x.wasm.
    const name = fileNameOf(urlText(url));
    return name ? { kind: "name", name } : null;
  }
  return null;
}

/**
 * @param {string} code  JavaScript source text.
 * @param {number} [lineOffset]  Added to reported lines (for inline scripts).
 * @param {import("./ast.js").ParseResult} [parsed]  Reuse this parse of `code` instead
 *   of re-parsing it.
 * @returns {{hits: {line: number, column: number, api: string, imports: ?string,
 *   compiles: boolean, bytes: ?object}[],
 *   parseError: string|null}}  `api` is what the site calls (`WebAssembly.instantiate`,
 *   `new WebAssembly.Instance`), `imports` the import object as written, or null where the
 *   call takes none or is given none, `compiles` true where the call takes no import object
 *   at all (`compile`, `compileStreaming`, `new WebAssembly.Module`, by CALLS and
 *   CONSTRUCTORS), `bytes` where its bytes come from (see the header).
 */
export function scanWasmSites(code, lineOffset = 0, parsed) {
  const { ast, parseError } = parsed ?? parseJs(code);
  if (parseError || !ast) {
    return { hits: [], parseError: parseError ?? null };
  }
  const hits = [];
  const push = (path, api, importsAt, constructor) => {
    const { node } = path;
    const arg = importsAt === null ? null : node.arguments[importsAt];
    hits.push({
      ...nodeLoc(node, lineOffset),
      api,
      imports: arg ? srcText(arg, code) : null,
      // A call that takes no import object only compiles: its imports are given where the
      // module is instantiated.
      compiles: importsAt === null,
      // An Instance is always handed a compiled module.
      bytes:
        constructor === "Instance"
          ? { kind: "module" }
          : bytesOf(node.arguments[0], path.scope),
    });
  };
  traverse(ast, {
    "CallExpression|OptionalCallExpression"(path) {
      const name = siteName(path.node.callee, CALLS);
      if (name) {
        push(path, `WebAssembly.${name}`, CALLS.get(name), null);
      }
    },
    NewExpression(path) {
      const name = siteName(path.node.callee, CONSTRUCTORS);
      if (name) {
        push(path, `new WebAssembly.${name}`, CONSTRUCTORS.get(name), name);
      }
    },
  });
  return { hits, parseError: null };
}
