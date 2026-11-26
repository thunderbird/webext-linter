// Whether a theme's ATN listing describes the theme. Runs only where the listing says the
// submission is a theme (`when: listing-theme`, src/addon/listing.js). Its listing cannot have
// screenshots, and a theme has no use to explain, so the agent judges only the description
// in the saved English listing. Every other listing is missing-atn-description's.
// The case carries no hint: the agent reads the listing in the folder the Review Details name
// (LISTING_ROOT), and answers "ask" where they name none, so the reviewer gets the question.
//
// Belongs here: the case. Does NOT belong here: reading the listing (->
// src/addon/listing.js), the wording (-> assets/registry.yaml).

import { listingLocus } from "../../lib/listing-cases.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} _ctx
   * @returns {{findings: object[], escalations: object[]}}
   */
  run(_ctx) {
    return { findings: [], escalations: [listingLocus()] };
  },
};
