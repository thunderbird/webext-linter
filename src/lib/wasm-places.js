// The WebAssembly of the artifact under review, gathered once and shared by the two checks
// that judge it: the module files it holds, each with its ground, and every place its code
// runs WebAssembly, each with the module file it names where it names one. wasm-module
// judges each module file (one case per file), wasm-runtime-code each place that runs a
// module that is no file of the artifact (one case per place).
//
// A module file is told by its content type (src/util/files.js fileKind), whatever its name.
// Its ground is the trusted release it is: its classification tag (the known-library hash,
// or a popular jsDelivr hit, src/lib/bundled.js and cdn-lookup.js), or its verified VENDOR
// source, or null where it has none, which makes it a black box. A trusted release raises no
// case (wasm-module), and neither does a place in a trusted library's own code
// (wasm-runtime-code).
//
// A place names a module file where its bytes come from a literal (src/parse/wasm-sites.js)
// whose file name is the module file's, compared case-folded. Only the name is compared: the
// folders around it differ between the source archive and the built add-on, and a query or
// fragment names nothing. Two module files of one name are both named.
//
// Every place in the add-on's code counts, Experiment code included: a module is judged where
// it runs, by the same black-box rules, whatever code runs it.
//
// Belongs here: gathering the modules and the places, and matching them. Does NOT belong
// here: finding the places (-> src/parse/wasm-sites.js), the cases and what they say (->
// src/checks/rules/wasm-module.js, wasm-runtime-code.js).

import { wasmSitesOf } from "../checks/extract.js";
import { verifiedVendorSource } from "../vendor/resolve.js";
import { basename, fileKind, FILE_KIND } from "../util/files.js";
import { nonAuthoredJs } from "./bundled.js";
import { withExperiment } from "../addon/store.js";

/** @typedef {import("../checks/registry.js").RunContext} RunContext */

/**
 * @typedef {object} WasmPlaces
 * @property {{file: string, trusted: ?string}[]} modules  Each module file, with the
 *   trusted release that vouches for it, or null for a black box.
 * @property {{file: string, line: number, column: number, api: string, imports: ?string,
 *   compiles: boolean, bytes: ?object, modules: string[], authored: boolean}[]} places
 *   Each place the code runs WebAssembly: `compiles` where the call only compiles and its
 *   imports are given where the module is instantiated, `bytes` where its bytes come from (src/parse/
 *   wasm-sites.js), `modules` the module files its literal names, none where it names none, `authored` false in a trusted
 *   library's own code.
 */

/**
 * The artifact's WebAssembly, gathered once and memoized on ctx.cache.
 * @param {RunContext} ctx  The ctx over the artifact under review.
 * @returns {Promise<WasmPlaces>}
 */
export function getWasmPlaces(ctx) {
  return ((ctx.cache ??= {}).wasmPlaces ??= gather(ctx));
}

/**
 * @param {RunContext} ctx
 * @returns {Promise<WasmPlaces>}
 */
async function gather(ctx) {
  const contentTypes = await ctx.contentTypes();
  const bundled = await ctx.bundled();
  const vendor = await ctx.vendor();
  const modules = [];
  // Every module the add-on ships: in a source review its Experiment folder too, whose code
  // is scanned for places as the rest is (src/addon/store.js withExperiment).
  for (const file of withExperiment(ctx.artifact).keys()) {
    if (fileKind(file, contentTypes.get(file) ?? null) !== FILE_KIND.WASM) {
      continue;
    }
    // Tagged where no VENDOR entry declares it: by its hash, or a popular CDN hit. A
    // declared one is vouched for by its verified source alone.
    const tag = bundled.wasm.find((t) => t.file === file);
    const trusted = tag
      ? tag.library
        ? `${tag.libraryId.name} ${tag.libraryId.version}`
        : null
      : verifiedVendorSource({ vendor, bundled }, file);
    modules.push({ file, trusted });
  }
  const named = (name) =>
    modules
      .filter((m) => basename(m.file).toLowerCase() === name.toLowerCase())
      .map((m) => m.file);
  const skip = await nonAuthoredJs(ctx);
  const places = [];
  for (const src of await ctx.jsSources()) {
    for (const site of wasmSitesOf(src).hits) {
      places.push({
        file: src.file,
        line: site.line,
        column: site.column,
        api: site.api,
        imports: site.imports,
        compiles: site.compiles,
        bytes: site.bytes,
        modules: site.bytes?.kind === "name" ? named(site.bytes.name) : [],
        authored: !skip.has(src.file),
      });
    }
  }
  return { modules, places };
}
