// What a submission folder says about the add-on's ATN listing, for --llm-auto-review: the
// folder the ATN review collector writes per add-on holds, beside the .xpi and the source
// archive, a `listing/` folder: an `info.json` (formatVersion 1) with what the review page and
// the developer edit page say, the listing's icon (`icon.<ext>`), the privacy policy
// (`privacy-policy.html`) and the listing pages of every language it has texts in, en-us
// always among them (`locales/<lang>.html`). The listing checks read the facts here
// (ctx.listing): a fact that alone decides a case settles it there. The saved pages, icon and
// policy are what the agent judges the rest from, read in the `listing/` folder the agent's
// prompts name (LISTING_ROOT, src/report/format.js schemaLines), so no case names them:
// nothing the collector saved may reach the developer.
//
// A fact the folder does not tell is null (noIcon false): the collector marks a field it
// could not read null. A missing file is never read as "the listing has none": only
// `info.json` says that, in `files`, where "none" is written only for what the site showed it
// has not.
//
// Belongs here: reading `info.json`. Does NOT belong here: which
// files of the folder are the submission (-> ./submission.js), what a check makes of the
// listing (-> src/checks/rules/*), or the wording (-> assets/registry.yaml).

import fs from "node:fs";
import path from "node:path";

import { parseJson } from "../util/json.js";

/** The `info.json` format this reads. Another one is not read at all. */
const FORMAT_VERSION = 1;

/**
 * @typedef {object} Listing
 * @property {string} folder  The submission folder's `listing/` folder, absolute.
 * @property {?boolean} theme  Whether the submission is a theme, by the type the review
 *   queue lists it with (`Theme` or `Extension`).
 * @property {?boolean} englishListing  Whether the listing has texts in a language starting
 *   with `en`, by the languages the developer edit page lists.
 * @property {?number} screenshotCount  The listing's screenshots, counted.
 * @property {?boolean} requiresPayment  The listing's "requires payment" flag.
 * @property {boolean} noIcon  The site showed the listing has no icon of its own
 *   (`files.icon` "none"), false where it has one or that is not known.
 * @property {?string} reviewUrl  The add-on's review page on ATN, where the review goes on.
 */

/**
 * The listing as the submission folder records it, or null where its `listing/` folder holds
 * no `info.json` of the format this reads, or one about another version than the add-on's.
 * @param {?string} folder  The submission folder, absolute, or null for a review that was
 *   given none.
 * @param {?string} version  The version the add-on's manifest.json declares.
 * @returns {?Listing}
 */
export function readListing(folder, version) {
  if (!folder) {
    return null;
  }
  const listingFolder = path.join(folder, "listing");
  let text;
  try {
    text = fs.readFileSync(path.join(listingFolder, "info.json"));
  } catch {
    return null;
  }
  const info = parseJson(text);
  if (
    !info ||
    typeof info !== "object" ||
    info.formatVersion !== FORMAT_VERSION ||
    // An info.json about another version answers nothing about this one.
    typeof version !== "string" ||
    info.version !== version
  ) {
    return null;
  }
  const flag = (value) => (typeof value === "boolean" ? value : null);
  const english = (lang) => lang === "en" || lang.startsWith("en-");
  // A listing has texts in one language at least, so an empty list is one the collector
  // could not read.
  const languages =
    Array.isArray(info.listingLanguages) &&
    info.listingLanguages.length > 0 &&
    info.listingLanguages.every((l) => typeof l === "string")
      ? info.listingLanguages.map((l) => l.toLowerCase())
      : null;
  return {
    folder: listingFolder,
    theme:
      info.type === "Theme" ? true : info.type === "Extension" ? false : null,
    englishListing: languages ? languages.some(english) : null,
    screenshotCount:
      Number.isInteger(info.screenshotCount) && info.screenshotCount >= 0
        ? info.screenshotCount
        : null,
    requiresPayment: flag(info.requiresPayment),
    noIcon: info.files?.icon === "none",
    // Printed as a link the reviewer clicks, so only an https address with nothing in it
    // that would end the link early.
    reviewUrl:
      typeof info.reviewUrl === "string" &&
      /^https:\/\/[^\s()<>[\]]+$/.test(info.reviewUrl)
        ? info.reviewUrl
        : null,
  };
}
