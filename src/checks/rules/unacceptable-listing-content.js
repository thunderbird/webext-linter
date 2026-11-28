// Whether the add-on's ATN listing - its name, summary and description - is spam,
// inappropriate or misleading, or breaches Mozilla's Acceptable Use Policy. No fact of the
// listing decides that, so every listing read raises the one case, and the agent reads the
// saved English listing pages. It clears an ordinary listing and hands any other to the
// reviewer, whose ruling it is. Runs only where a listing was read (`when: listing`). Where
// none was, its manual-checks twin (unacceptable-listing-content-manual) asks the reviewer.
// The case carries no hint: the agent reads the listing in the folder its prompt names
// (LISTING_ROOT).
//
// Belongs here: the case. Does NOT belong here: reading the listing (->
// src/addon/listing.js), the wording (-> assets/registry.yaml).

import { listingLocus } from "../../lib/listing-cases.js";

export default {
  /**
   * @returns {{findings: object[], escalations: object[]}}
   */
  run() {
    return { findings: [], escalations: [listingLocus()] };
  },
};
