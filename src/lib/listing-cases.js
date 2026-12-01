// What the listing checks share: the locus of a finding or a case about the add-on's ATN
// listing. The listing is no file of either artifact, so its cases name none, and they carry
// no hint: the agent reads the listing in the folder its prompt names (LISTING_ROOT), and
// nothing the ATN review collector saved may reach the developer through a case. The one
// listing check judged from the code, missing-payment-disclosure, names the reviewed
// artifact instead, so its entry carries the root of that code.
//
// Belongs here: the locus. Does NOT belong here: reading the listing (->
// src/addon/listing.js), which case each check raises (-> src/checks/rules/*), or the
// wording the agent is handed (-> assets/registry.yaml).

import { ARTIFACT_NONE } from "./artifacts.js";

/**
 * The locus of a finding or a case about the listing: no file, no artifact of the
 * submission.
 * @returns {{file: null, loc: null, artifact: string}}
 */
export function listingLocus() {
  return { file: null, loc: null, artifact: ARTIFACT_NONE };
}
