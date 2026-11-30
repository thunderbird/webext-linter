// Puts each WebAssembly module file of the artifact under review that no trusted release
// vouches for to the agent, one case per file. A module is a binary nobody reads. It can act
// only through what the code hands it when it is run, and matters only through what it
// returns, so it is judged where it is run, from the code around it, never from its bytes.
//
// A trusted release (src/lib/wasm-places.js: the known-library list, a popular jsDelivr hit, or
// a verified VENDOR entry) raises no case: its module and its published glue are trusted, as a
// recognised JavaScript library is, and a judgment of it would judge its authors, which the
// developer cannot change. Every other module is a black box. The case names the places whose
// bytes the scan traced to the file, by its file name, or says it traced none. The agent
// finds every place the file is run, and judges the module once, there, by the black-box
// rules (assets/registry.yaml).
// A module file nothing runs is cleared, and unused-files reports it in the XPI. A module the
// code runs from bytes that are no file of the artifact is wasm-runtime-code's. A module
// Experiment code runs is judged as any other, where it runs.
//
// It reads the artifact under review (`input: source`): the XPI in an XPI review, the archive
// in a source review. A module committed to a source archive is judged as any other: a black
// box unless a trusted release vouches for it. A module the release build makes is no file of
// the archive, and no case: its source is reviewed.
//
// Belongs here: one case per module file, and what it says. Does NOT belong here: what a file
// is (-> src/util/files.js fileKind), identifying a release (-> src/lib/bundled.js,
// src/lib/cdn-lookup.js), gathering the modules and places (-> src/lib/wasm-places.js), the
// wording (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { getWasmPlaces } from "../../lib/wasm-places.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx  The ctx over the artifact under review.
   * @returns {Promise<{findings: [], escalations: Escalation[]}>}
   */
  async run(ctx) {
    const { modules, places } = await getWasmPlaces(ctx);
    const escalations = [];
    for (const { file, trusted } of modules) {
      const at = ctx.artifact.at(file);
      // A trusted release is trusted: no case.
      if (trusted) {
        ctx.note?.(at, `trusted: ${trusted}`, VERDICT.PASS);
        continue;
      }
      ctx.note?.(at, "no trusted release", VERDICT.UNSURE);
      const named = places
        .filter((p) => p.modules.includes(file))
        .map((p) => `${p.file}:${p.line}`);
      escalations.push({
        ...at,
        item: "no trusted release",
        hint: named.length
          ? `named at ${named.join(", ")}`
          : "the scan traced no WebAssembly call to it",
      });
    }
    return { findings: [], escalations };
  },
};
