// Whether the add-on requires payment while its ATN listing's "requires payment" flag is off.
// The flag is a fact of the review page (src/addon/listing.js): set, nothing is undisclosed
// and there is no case. Otherwise the agent judges from the code and the saved English
// listing whether the add-on, or the service it relies on, requires payment.
// Runs only where a listing was read (`when: listing`). Where none was, its manual-checks twin
// (missing-payment-disclosure-manual) asks the reviewer. The case carries no hint: the agent
// reads the listing in the folder its prompt names (LISTING_ROOT).
//
// Belongs here: whether the listing decides it. Does NOT belong here: reading the listing (->
// src/addon/listing.js), the wording (-> assets/registry.yaml).

import { listingLocus } from "../../lib/listing-cases.js";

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
    return { findings: [], escalations: [listingLocus()] };
  },
};
