// Puts to the reviewer every file of the source archive the review does not read. A source
// review rests on two things: the source is reviewed, and the submitted XPI is built from it.
// The build check stands for the second. This check makes sure no file of the source escapes
// the first: a file that is neither code the review reads (parsed by the checks, or read by the
// agent in the sweeps) nor known to be no code (text data, the files every project carries,
// media told by their magic bytes) is a case. No list of languages is kept - what the review
// does not read is everything src/util/files.js fileKind does not name - so a Go file, a shell
// or Python script and a Makefile are all cases, whether the build runs them or not. An
// archive is left to committed-build-artifact, a WebAssembly module to wasm-module.
//
// The agent screens each case in `settle` (`settle-verbs: [cleared, ask]`): it clears one that
// is no code, unused, or only tells a build tool what to do, and sends on one the add-on is
// built from (`sent-on-to: read-source`), with a hint on how the release build uses it
// (`ask-hint`). There the reviewer reads it: "Safe" clears it, "Not reviewable" reports it and
// ends the review late as unreviewable code. Without an agent, every case is listed under
// Extended Code Review.
//
// Belongs here: which files of the source become cases. Does NOT belong here: what kind a file
// is (-> src/util/files.js fileKind, src/lib/content-types.js), the phase and its wording (->
// assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { extname, fileKind, FILE_KIND } from "../../util/files.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx  The ctx over the source archive.
   * @returns {Promise<{findings: [], escalations: Escalation[]}>}
   */
  async run(ctx) {
    const contentTypes = await ctx.contentTypes();
    const escalations = [];
    // The source view: the archive without its Experiment folder, whose code
    // experiment-manual-review puts to the reviewer.
    for (const file of ctx.artifact.files.keys()) {
      if (
        fileKind(file, contentTypes.get(file) ?? null) !== FILE_KIND.UNKNOWN
      ) {
        continue;
      }
      const at = ctx.artifact.at(file);
      ctx.note?.(at, "not read by the review", VERDICT.UNSURE);
      const contentType = contentTypes.get(file);
      escalations.push({
        ...at,
        item: extname(file) || "no extension",
        // A binary's own type says what it is, and a text file has none to say.
        ...(contentType ? { hint: contentType } : {}),
      });
    }
    return { findings: [], escalations };
  },
};
