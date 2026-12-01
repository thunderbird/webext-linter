// The add-ons already on ATN whose name the submission uses: the candidates it could be a
// fork of. A name match is all this is - never a verdict, and never a comparison of code. The
// match is loose on purpose: the agent judges each candidate (forked-add-on-candidates), and
// clears one whose shared words are a technical term or a product both add-ons work with.
//
// A catalog add-on is a candidate in two ways. Its name is the same as one of the
// submission's names (sameName), with nothing left out but case and spacing. Or its name is
// extended: every one of its words (wordsOf, which leaves out what the add-on is for, the
// words after "for", and the English joining words of the `stopword` module) appears in one
// of the submission's names, and at least one of those words is rare in the catalog
// (FORK_NAME_RARE_MAX). A word in more catalog names is a filler word, so the catalog itself
// decides which words are filler. One direction only: the catalog name contained in the
// submission's, so "Quicktext Lite" has the candidate "Quicktext" while "Quicktext" has none.
// The submission's own catalog entry, by its id, is never a candidate. Each catalog add-on is
// a candidate of its own, with its ATN slug, so two add-ons sharing a name are two.
//
// Belongs here: the matching and the one list of names a submission states (the shipped
// manifest.json name in each of its locales, and the listing's names). Does NOT belong here:
// fetching the catalog (-> src/lib/ext-catalog.js), reading the locale names (->
// src/lib/locales.js localizedNames) or the listing (-> src/addon/listing.js), or the
// question asked (-> assets/registry.yaml).

import { eng as STOPWORDS } from "stopword";

import { FORK_NAME_RARE_MAX } from "../config.js";
import { localizedNames } from "./locales.js";

/** @typedef {import("./ext-catalog.js").CatalogAddon} CatalogAddon */

const JOINING_WORDS = new Set(STOPWORDS);

/**
 * What an add-on is for: "for" and the words after it, up to a separator. "Cloud Attachment
 * for Nextcloud" is for Nextcloud, and "Nextcloud" names no add-on. "for Thunderbird" goes the
 * same way. A hyphen keeps a word whole here too: "for" counts only standing alone, so
 * "Send-for-Later" is one word, and the part runs over a hyphen inside a word, so "for
 * G-Suite" is left out whole. It ends at a spaced hyphen (" - "), an en or em dash, or one of
 * the other separators.
 */
const FOR_PART =
  /(?<![\p{L}\p{N}-])for(?![\p{L}\p{N}-])(?:(?!\s-\s)[^–—,()[\]:|/;!?])*/giu;

/**
 * A text's words: compatibility-normalized (so "uBlock₀" reads "ublock0"), lower case, split on
 * everything that is not a letter, a digit or a hyphen. A hyphen inside a word keeps it whole
 * ("DS-BCC" is one word).
 * @param {string} text
 * @returns {string[]}
 */
function tokensOf(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => w !== "");
}

/**
 * The words of a name that can name an add-on: what it is for and the joining words left
 * out.
 * @param {string} name
 * @returns {Set<string>}
 */
function wordsOf(name) {
  return new Set(
    tokensOf(name.replace(FOR_PART, " ")).filter((w) => !JOINING_WORDS.has(w))
  );
}

/**
 * Whether two names are the same, apart from case and spacing. Nothing else is left out:
 * "Emoji for Thunderbird" is not "Emoji".
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameName(a, b) {
  const plain = (name) =>
    name.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
  return plain(a) === plain(b);
}

/**
 * Every name the submission states: the shipped manifest.json name, in each locale that
 * defines it, and where a listing was read, the listing's names.
 * @param {import("../checks/registry.js").RunContext} ctx  The shipped XPI's context: the
 *   locale names are read from its files.
 * @returns {string[]}
 */
export function submittedNames(ctx) {
  const names = localizedNames(ctx).pairs.map((p) => p.name);
  return [...new Set([...names, ...(ctx.listing?.names ?? [])])];
}

/**
 * The submission's id, as the shipped manifest.json declares it.
 * @param {?object} manifest  The parsed manifest.json.
 * @returns {?string}
 */
export function declaredId(manifest) {
  const id =
    manifest?.browser_specific_settings?.gecko?.id ??
    manifest?.applications?.gecko?.id;
  return typeof id === "string" ? id : null;
}

/**
 * @typedef {object} ForkCandidate
 * @property {string} name  The catalog add-on's listing name.
 * @property {string} slug  Its ATN slug: two add-ons can share a name, never a slug.
 */

/**
 * The catalog add-ons the submission's names point at, one per add-on, sorted by name and
 * then slug. Two add-ons sharing a name are two candidates.
 * @param {{names: string[], catalog: CatalogAddon[], ownId: ?string}} input
 *   names: every name the submission states. catalog: the ATN catalog. ownId: the
 *   submission's id, whose catalog entry is its own.
 * @returns {ForkCandidate[]}
 */
export function forkCandidates({ names, catalog, ownId }) {
  // How many catalog names each word is in, counted once over the whole catalog.
  const frequency = new Map();
  const catalogWords = catalog.map((addon) => {
    const words = wordsOf(addon.name);
    for (const w of words) {
      frequency.set(w, (frequency.get(w) ?? 0) + 1);
    }
    return [...words];
  });
  const submitted = names.map(wordsOf);
  const found = [];
  catalog.forEach((addon, i) => {
    if (addon.id === ownId) {
      return;
    }
    const words = catalogWords[i];
    const extended =
      words.some((w) => frequency.get(w) <= FORK_NAME_RARE_MAX) &&
      submitted.some((own) => words.every((w) => own.has(w)));
    if (extended || names.some((name) => sameName(name, addon.name))) {
      found.push({ name: addon.name, slug: addon.slug });
    }
  });
  return found.sort(
    (a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)
  );
}
