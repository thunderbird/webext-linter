// Obtains the catalog of add-ons on ATN (webext-reports' all.json): each add-on with a version
// for the current Thunderbird release or ESR, by its id, listing name and slug. The fork
// candidates are read against it (src/lib/fork-candidates.js). Cached like every download, and
// reused while it is no older than CACHE_MAX_AGE_DAYS.
//
// The one download a review can do without. Every other question asked of a host is one the
// review cannot be completed without, so its failure ends the run (src/util/net.js). This one
// only sharpens a question that is asked either way: the plain fork question (forked-add-on)
// is asked in every review, and without a catalog it stands alone. So a catalog that cannot be
// had - no answer, no network, a 404, a broken body, or a stale copy that cannot be refreshed -
// is null, never an exit.
//
// A catalog without slugs is different: it is an all.json this linter was not written for.
// The slug tells apart add-ons that share a name, so such a catalog ends the run (exit 2)
// rather than pass for none. A cached copy without slugs, saved before all.json carried
// them, is downloaded again.
//
// Belongs here: the fetch/cache IO and reading the catalog's shape. Does NOT belong here: the
// name matching (-> src/lib/fork-candidates.js) or the questions asked (->
// assets/registry.yaml).

import fs from "node:fs";
import path from "node:path";

import { debug } from "../util/log.js";
import { writeFileAtomic } from "../util/atomic.js";
import { seededDownload } from "../util/download.js";
import { parseJson } from "../util/json.js";
import {
  fetchWithTimeout,
  withHttpStatus,
  NetworkGoneError,
  NoAnswerError,
} from "../util/net.js";
import { EXT_CATALOG_URL, EXT_CATALOG_CACHE } from "../config.js";
import { cacheAgeHours, cacheIsStale } from "../util/cache-age.js";

/**
 * @typedef {object} CatalogAddon
 * @property {string} id  The add-on's id.
 * @property {string} name  Its ATN listing name.
 * @property {string} slug  Its ATN slug, which tells apart add-ons sharing a name.
 */

/**
 * @param {string} cacheDir  The catalog cache directory.
 * @returns {string} Path of the cached catalog.
 */
export function cachedCatalogPath(cacheDir) {
  return path.join(cacheDir, "all.json");
}

/**
 * The catalog's add-ons, read from its text, or null where the text is not a catalog: it does
 * not parse, or holds no add-on with a string id and name. Only the id, the name and the slug
 * are kept. An add-on without a string slug keeps none (see lacksSlugs).
 * @param {string} text
 * @returns {?CatalogAddon[]}
 */
export function parseCatalog(text) {
  const json = parseJson(text);
  if (!Array.isArray(json?.addons)) {
    return null;
  }
  const addons = json.addons
    .filter((a) => typeof a?.id === "string" && typeof a?.name === "string")
    .map(({ id, name, slug }) =>
      typeof slug === "string" && slug !== ""
        ? { id, name, slug }
        : { id, name }
    );
  return addons.length > 0 ? addons : null;
}

/**
 * Whether any add-on of a catalog has no slug: an all.json this linter was not written for.
 * @param {CatalogAddon[]} addons
 * @returns {boolean}
 */
export function lacksSlugs(addons) {
  return addons.some((a) => a.slug === undefined);
}

/**
 * Resolve the catalog: a cached copy no older than a day, or a fresh download, or null where
 * neither can be had (see the header). Cache-first like resolveLibraryHashes, and a cached copy
 * that does not read as a catalog is downloaded again.
 * @param {{cacheDir?: string}} [opts]
 * @returns {Promise<?CatalogAddon[]>}
 */
export async function resolveExtCatalog({ cacheDir = EXT_CATALOG_CACHE } = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cached = cachedCatalogPath(cacheDir);
  const seeded = seededDownload(cached);
  if (seeded === undefined && !cacheIsStale(cached)) {
    const addons = parseCatalog(fs.readFileSync(cached, "utf8"));
    if (addons && !lacksSlugs(addons)) {
      debug(
        `Using cached ATN add-on catalog (${cacheAgeHours(cached)} h old): ${cached}`
      );
      return addons;
    }
    debug(
      `Cached ATN add-on catalog does not read, or has no slugs, re-downloading: ${cached}`
    );
  }

  const url = EXT_CATALOG_URL;
  debug(
    `Downloading the ATN add-on catalog from ${url} - ${fs.existsSync(cached) ? "the cached copy is older than a day, or does not read" : "none cached"} ...`
  );
  let text;
  try {
    text = await fetchWithTimeout(
      url,
      async (res) => {
        if (!res.ok) {
          throw withHttpStatus(
            new Error(
              `Failed to download the ATN add-on catalog: HTTP ${res.status} ${res.statusText} (${url}).`
            ),
            res
          );
        }
        return res.text();
      },
      undefined,
      undefined,
      seeded
    );
  } catch (err) {
    if (
      err instanceof NoAnswerError ||
      err instanceof NetworkGoneError ||
      err?.status === 404
    ) {
      debug(
        `No ATN add-on catalog, the fork question is asked plain: ${err.message}`
      );
      return null;
    }
    throw err;
  }
  const addons = parseCatalog(text);
  if (!addons) {
    debug(
      `The downloaded ATN add-on catalog does not read (${text.length} bytes), the fork question is asked plain.`
    );
    return null;
  }
  if (lacksSlugs(addons)) {
    throw new Error(
      `The ATN add-on catalog has add-ons without a slug (${url}): this linter needs an all.json that names each add-on's slug.`
    );
  }
  // Atomic, so an interrupted download is not reused as a truncated cache.
  writeFileAtomic(cached, text);
  debug(`Wrote ${text.length} bytes to ${cached}`);
  return addons;
}
