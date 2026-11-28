// SCA only: asks the reviewer who held the build safe and built it themselves whether the
// source builds into the shipped XPI (`when:` in assets/registry.yaml). Only a build can
// answer it. A mismatch or a failed build reports build-not-reproduced or build-fails and
// aborts the review: a source that does not build into the shipped XPI attests nothing
// about it, so nobody is then asked to install it.
//
// Belongs here: raising the question, anchored at the submission's package.json. Does NOT
// belong here: when it is asked (-> asked-in, assets/registry.yaml) or the wording
// (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: [], escalations: Escalation[]}}
   */
  async run(ctx) {
    // Null when the source documents no build at all: the question then carries no locus
    // rather than pointing at a package.json the submission lacks.
    const { anchor } = await ctx.buildReview();
    ctx.note?.(ctx.artifact.at(anchor), "the built XPI", VERDICT.UNSURE);
    return { findings: [], escalations: [{ ...ctx.artifact.at(anchor) }] };
  },
};
