// Escalates a whole-add-on manual review for an Experiment that is not a published API
// draft: Experiments (experiment_apis) run with full access to Thunderbird's internals,
// so they need a careful human code review beyond the automated checks. Emits one
// locus-less manual-review reminder. It raises no finding, and a reported case
// carries its registry entry's error severity. Its registry `when: custom-experiment`
// loads it only where an Experiment is not a published draft, so an add-on shipping only
// drafts gets no ask. Without --allow-experiments such an add-on never reaches it, since
// experiment-not-allowed, the first check, aborts the review.
//
// Belongs here: the isExperiment gate and the single escalation. Does NOT belong
// here: the deterministic->manual routing (registry.js + escalation.js) or the
// authored instructions/response (assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { isExperiment } from "../../lib/util.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: [], escalations: Escalation[]}}
   */
  run(ctx) {
    const m = ctx.manifest?.json;
    if (!m || !isExperiment(m)) {
      ctx.note?.(ctx.manifest.locus(), "not an Experiment", VERDICT.SKIPPED);
      return { findings: [], escalations: [] };
    }
    ctx.note?.(
      ctx.manifest.locus(),
      "Experiment - manual review",
      VERDICT.UNSURE
    );
    // A whole-add-on reminder: no locus, so it renders as the instruction +
    // suggested response alone under Extended Manual Review.
    return { findings: [], escalations: [ctx.artifact.at()] };
  },
};
