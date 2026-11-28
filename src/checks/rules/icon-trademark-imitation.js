// Whether the icon on the add-on's ATN listing imitates or incorporates the Thunderbird,
// Firefox or Mozilla logo. The agent judges the saved icon. The icons the package ships are
// shipped-icon-trademark-imitation's. Runs only where a listing was read that has an icon of
// its own (`when: listing AND NOT listing-no-icon`, src/addon/listing.js): a listing the site
// showed to have none has nothing to imitate. Where no listing was read, its manual-checks
// twin (icon-trademark-imitation-manual) asks the reviewer. The case carries no hint: the
// agent reads the listing in the folder its prompt names (LISTING_ROOT).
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
