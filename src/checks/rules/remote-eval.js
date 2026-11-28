// Code whose source may be remote is executed dynamically - the
// statically-undecidable fetch().then(eval) pattern. Whether the executed code
// is remote cannot be decided from the source, so each occurrence escalates to a
// reviewer. The definite dynamic-execution cases are separate deterministic
// checks (eval-call, function-constructor, string-timer, csp-unsafe-eval,
// csp-unsafe-inline).
//
// It reads the review target (`input: source`): the XPI in an XPI review, the archive in a
// source review. There the XPI is build output - bundled, minified, transformed - whose files
// cannot be tied back to the source, so its libraries cannot be told from the developer's own
// code. The source is where the developer's code is read.
//
// Belongs here: one escalation per ambiguous fetch().then(eval) hit. Does NOT
// belong here: the scan (-> getEvalScan in src/lib/eval-scan.js), the
// deterministic->manual routing (-> src/checks/registry.js +
// src/checks/escalation.js), and authored wording (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { getEvalScan } from "../../lib/eval-scan.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: [], escalations:
   *   import("../escalation.js").Escalation[]}}
   */
  async run(ctx) {
    const escalations = [];
    for (const hit of (await getEvalScan(ctx)).hits) {
      if (hit.type !== "ambiguous-fetch-eval") {
        continue;
      }
      const loc = { line: hit.line, column: hit.column };
      // The hit's own file and line ARE the locus, so neither the instructions nor the
      // suggested response names them and every hit collapses into a single entry with
      // a locus per site.
      escalations.push({ ...ctx.artifact.at(hit.file, loc) });
      ctx.note?.(
        ctx.artifact.at(hit.file, loc),
        "fetch().then(eval)",
        VERDICT.UNSURE
      );
    }
    return { findings: [], escalations };
  },
};
