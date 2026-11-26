// Puts each WebAssembly text file (.wat) of the source archive to the agent, one case per file.
// WebAssembly text is source the agent reads in the sweeps (src/util/files.js
// AGENT_READ_EXTENSIONS), and the module the release build compiles from it is the build
// check's, so the text has to be source written to be read, not a disassembly of a compiled
// module printed back as text. Whether it is, the agent decides by reading it: the linter keeps
// no rule of its own for what reads as written source.
//
// Belongs here: one case per .wat. Does NOT belong here: judging a module where it is run (->
// wasm-module.js, wasm-runtime-code.js), the wording (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { extname } from "../../util/files.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx  The ctx over the source archive.
   * @returns {{findings: [], escalations: Escalation[]}}
   */
  run(ctx) {
    const escalations = [];
    for (const file of ctx.artifact.files.keys()) {
      if (extname(file) !== ".wat") {
        continue;
      }
      const at = ctx.artifact.at(file);
      ctx.note?.(at, "WebAssembly text to read", VERDICT.UNSURE);
      escalations.push({ ...at });
    }
    return { findings: [], escalations };
  },
};
