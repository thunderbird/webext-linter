// Whether the add-on is meant for a limited or non-public audience - a tool that works only
// inside one company or organization, or one built for testing or as a demo - and would be
// better self-hosted than publicly listed on ATN. Nothing in the package decides that, so
// every review with a listing raises one case with no location: the agent judges it in
// settle from the code it read and from the listing in the folder its prompt names
// (LISTING_ROOT), and puts it to the reviewer where it cannot. Runs only where a listing was
// read (`when: listing`). Where none was, its manual-checks twin
// (suitability-for-listing-manual) asks the reviewer.
//
// Belongs here: raising the one case. Does NOT belong here: the wording and what the agent
// judges (-> assets/registry.yaml), the deterministic->manual routing (-> registry.js +
// escalation.js).

import { VERDICT } from "../../lib/enum.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: [], escalations: Escalation[]}}
   */
  run(ctx) {
    ctx.note?.(
      ctx.manifest.locus(),
      "the audience is judged - manual review",
      VERDICT.UNSURE
    );
    // A whole-add-on question: no locus, so it renders as the instruction + suggested
    // response alone under Extended Code Review.
    return { findings: [], escalations: [ctx.artifact.at()] };
  },
};
