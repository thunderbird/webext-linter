// Whether the icon on the add-on's ATN listing imitates or incorporates the Thunderbird,
// Firefox or Mozilla logo. A listing the site showed to have no icon of its own has nothing
// to imitate, so there is no case (src/addon/listing.js). Otherwise the agent judges the
// saved icon. The icons the package ships are shipped-icon-trademark-imitation's.
// Runs only where a listing was read (`when: listing`). Where none was, its manual-checks twin
// (icon-trademark-imitation-manual) asks the reviewer. The case carries no hint: the agent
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
    if (ctx.listing?.noIcon) {
      return { findings: [], escalations: [] };
    }
    return { findings: [], escalations: [listingLocus()] };
  },
};
