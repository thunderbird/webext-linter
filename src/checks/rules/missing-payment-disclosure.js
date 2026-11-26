// Whether the add-on requires payment while its ATN listing's "requires payment" flag is off.
// The flag is a fact of the review page (src/addon/listing.js): set, nothing is undisclosed
// and there is no case. Otherwise the agent judges from the code and the saved English
// listing whether the add-on, or the service it relies on, requires payment.
// The case carries no hint: the agent reads the listing in the folder the Review Details name
// (LISTING_ROOT), and answers "ask" where they name none, so the reviewer gets the question.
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
