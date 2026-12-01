// Whether the add-on's main function requires payment while its ATN listing's "requires
// payment" flag is off. Runs only where the listing stores the flag (`when:
// listing-payment-known`, src/addon/listing.js). Where it does not, its manual-checks twin
// (missing-payment-disclosure-manual) asks the reviewer, who looks at the live listing. The
// flag stored as set discloses the payment, so there is no case. Stored as off, the rule
// raises one case, and the agent judges it from the add-on's code alone. The case names the
// reviewed artifact, not the listing, so its prompt entry carries that artifact's root: the
// folder of the code the agent judges. It carries no hint.
//
// Belongs here: whether the flag decides it. Does NOT belong here: reading the listing (->
// src/addon/listing.js), the wording (-> assets/registry.yaml).

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: object[], escalations: object[]}}
   */
  run(ctx) {
    if (ctx.listing?.requiresPayment === true) {
      return { findings: [], escalations: [] };
    }
    return { findings: [], escalations: [ctx.artifact.at()] };
  },
};
