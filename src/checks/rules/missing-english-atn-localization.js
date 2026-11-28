// Whether the add-on's ATN listing has an English version. The languages the listing has
// texts in are a fact of the developer edit page (src/addon/listing.js): none of them English
// reports the case. Otherwise the agent judges whether the saved English listing really is
// written in English.
// Runs only where a listing was read (`when: listing`). Where none was, its manual-checks twin
// (missing-english-atn-localization-manual) asks the reviewer. The case carries no hint: the
// agent reads the listing in the folder its prompt names (LISTING_ROOT).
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
    if (ctx.listing?.englishListing === false) {
      return { findings: [finding(listingLocus())], escalations: [] };
    }
    return { findings: [], escalations: [listingLocus()] };
  },
};
