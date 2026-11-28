// Whether the add-on's ATN listing explains how to use the add-on and where its entry points
// are, with screenshots. A listing with no screenshot reports the case, a fact of the review
// page (src/addon/listing.js). Otherwise the agent judges the saved English listing's text.
// A theme's listing is missing-atn-theme-description's. Runs only where a listing was read
// that does not say it is a theme (`when: listing AND NOT listing-theme`). Where none was, its
// manual-checks twin (missing-atn-description-manual) asks the reviewer. The case carries no
// hint: the agent reads the listing in the folder its prompt names (LISTING_ROOT).
//
// Belongs here: whether the listing decides it. Does NOT belong here: reading the listing (->
// src/addon/listing.js), the wording (-> assets/registry.yaml).

import { finding } from "../../report/finding.js";
import { listingLocus } from "../../lib/listing-cases.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: object[], escalations: object[]}}
   */
  run(ctx) {
    if (ctx.listing?.screenshotCount === 0) {
      return { findings: [finding(listingLocus())], escalations: [] };
    }
    return { findings: [], escalations: [listingLocus()] };
  },
};
