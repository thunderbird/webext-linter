// Whether the add-on's ATN listing explains how to use the add-on and where its entry points
// are, with screenshots. One case for the agent, whatever the screenshot count: it judges the
// saved English listing's text and the count together (LISTING_ROOT/info.json). A listing
// passes with a description that has substance or with screenshots, and is reported only with
// neither.
// A theme's listing is missing-atn-theme-description's. Runs only where a listing was read
// that does not say it is a theme (`when: listing AND NOT listing-theme`). Where none was, its
// manual-checks twin (missing-atn-description-manual) asks the reviewer. The case carries no
// hint: the agent reads the listing in the folder its prompt names (LISTING_ROOT).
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
