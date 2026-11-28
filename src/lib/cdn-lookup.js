// Second-tier library identifier: for a bundled file the Mozilla hash DB did NOT
// recognize - an unidentified minified bundle that would otherwise fall to
// minified-code, or a readable file large enough to be a library shipped un-minified
// (CDN_LOOKUP_READABLE_MIN_BYTES) - ask the jsDelivr CDN whether the file's exact bytes
// are a known published release. jsDelivr indexes the raw SHA-256 of every file it serves, so
// `GET <CDN_LOOKUP_URL><sha256>` is a content-addressed reverse lookup (no filename
// guessing) returning `{type, name, version, file}` on a hit, 404 on a miss.
//
// A surviving hit is IDENTIFIED - the tag gets a `libraryId` (so the OSV audit covers it)
// and a `cdn` marker holding the canonical, trusted+pinned jsDelivr source URL - but
// whether it is TRUSTED depends on popularity, the same trust bar a declared
// VENDOR/package.json source gets (isPopular). jsDelivr is uncurated, so a match alone
// is not trust:
//   - POPULAR -> joins the vendored family, exactly like a Mozilla hash match: the tag
//     becomes `library` (so minified-code skips it), the file is excluded from scanning,
//     and find-lib-on-cdn surfaces the "declare it" finding.
//   - NOT popular -> the package name must also match the bundled file's name
//     (packageMatchesFile): jsDelivr indexes every byte it serves, so the same bytes can
//     be a copy vendored INSIDE an unrelated package (e.g. a pdf-lib.min.js re-published
//     under some SDK package) - naming that package as "the upstream" would misattribute
//     the file. A mismatched not-popular hit is therefore discarded entirely (no
//     libraryId, no cdn tag), exactly as if the lookup had missed. A matching one is
//     identified but UNtrusted (markUntrusted): a minified/obfuscated one is
//     unreadable, so it stays non-authored and untrusted-minified-library rejects it. A
//     readable one is reviewed as authored code and untrusted-library flags it (info).
//     find-lib-on-cdn stays silent.
// (Mozilla hash-DB matches are NOT gated - DB membership is the signal. A POPULAR CDN
// hit is deliberately name-agnostic: canonical packages often serve files named unlike
// the package, e.g. pdf.mjs from pdfjs-dist.)
//
// Hits are cached on disk, so a repeat review of the same bundle makes no request: a file
// hash names one release, and that never changes. A miss - jsDelivr's 404 - is never kept: a
// 404 can be a passing fault of the host as well as "no such file", and a file absent today
// can be published tomorrow, so it is asked again on the next run. An entry seeding a
// response (`{fake: ...}`, src/util/net.js seededResponse) is a test's stand-in for what
// jsDelivr does: the lookup is made with it played in place of the host, and what it gives
// is taken as jsDelivr's: a hit is kept, a miss is not. With the lookup off, every tag is left untouched, so a minified file
// falls through to
// minified-code and a readable one is scanned as authored source. A lookup jsDelivr does
// not answer ends the review (src/util/net.js), like every other question the review asks
// a host.
//
// Belongs here: the per-file lookup, the disk cache IO, and the tag promotion.
// Does NOT belong here: the raw hashing (src/normalize/hash.js rawSha256), the
// finding (src/checks/rules/find-lib-on-cdn.js), or the OSV audit
// (src/vendor/verify.js auditIdentifiedLibraries).

import fs from "node:fs";
import path from "node:path";

import { debug } from "../util/log.js";
import { writeFileAtomic } from "../util/atomic.js";
import { rawSha256 } from "../normalize/hash.js";
import { defaultNet, isPopular } from "../vendor/verify.js";
import { rethrowIfFatal } from "./errors.js";
import { markUntrusted, MIN_CLASSIFY_BYTES } from "./bundled.js";
import { parseJson } from "../util/json.js";
import { stripVersionSuffix } from "./util.js";

import {
  CDN_LOOKUP_URL,
  CDN_LOOKUP_CACHE,
  CDN_LOOKUP_READABLE_MIN_BYTES,
} from "../config.js";
import { seededResponse } from "../util/net.js";

/** @typedef {import("../addon/load.js").Addon} Addon */
/** @typedef {import("../vendor/verify.js").VendorNet} VendorNet */
/** @typedef {{type: string, name: string, version: string, file: string}} CdnHit */

/**
 * Build the canonical jsDelivr CDN URL for a lookup hit - a trusted + pinned
 * vendor source (src/vendor/sources.js), so the entry it suggests is verifiable.
 * @param {CdnHit} hit
 * @returns {string}
 */
export function cdnUrl({ type, name, version, file }) {
  const base = type === "gh" ? "gh" : "npm";
  return `https://cdn.jsdelivr.net/${base}/${name}@${version}${file}`;
}

/**
 * Identify unrecognized bundles (a minified one, or a large readable one likely to be a
 * library shipped un-minified) via the jsDelivr hash lookup. A POPULAR hit is tagged
 * libraryId + cdn and joins the vendored family (library). A not-popular one is marked
 * untrusted when its package name matches the bundled file's name, and discarded like a
 * miss when it does not (a copy vendored inside an unrelated package - see the header).
 * Mutates the tags in `addon.bundled.classified` and the `nonAuthored` set in place, and
 * asks the same of each WebAssembly module (`addon.bundled.wasm`), which only a popular hit
 * vouches for. Must run AFTER classifyBundled (Mozilla hashes) and BEFORE
 * auditIdentifiedLibraries, so a CDN match is OSV-audited like any other identified library.
 *
 * @param {Addon} addon
 * @param {object} [opts]
 * @param {VendorNet} [opts.net]      Injectable transport (fetchJson), defaults to
 *   the real fetch. A unit test injects its own.
 * @param {string} [opts.cacheDir]    Where hash->result is cached.
 * @param {boolean} [opts.enabled]    Off disables the lookup entirely (--cdn-lib-lookup false).
 * @returns {Promise<void>}
 */
export async function resolveCdnLibraries(
  addon,
  { net = defaultNet, cacheDir = CDN_LOOKUP_CACHE, enabled = true } = {}
) {
  const classified = addon?.bundled?.classified;
  // Disabled, or nothing to do: skip entirely, making no request.
  if (!enabled || !classified) {
    return;
  }
  const nonAuthored = addon.bundled.nonAuthored;
  const cache = loadCache(cacheDir);
  let dirty = false;
  // The release a file's exact bytes are, or null: from the cache, else asked of jsDelivr.
  // Only a hit is kept (see the header).
  const hitFor = async (buf) => {
    const hash = rawSha256(buf);
    const entry = Object.prototype.hasOwnProperty.call(cache, hash)
      ? cache[hash]
      : undefined;
    if (isCachedHit(entry)) {
      return entry;
    }
    // Not asked yet, or an entry this cache does not answer with (a seeded response, an
    // older version's miss, a corrupt or foreign value): asked again.
    const { hit } = await lookupHash(net, hash, seededResponse(entry));
    if (hit) {
      cache[hash] = hit;
      dirty = true;
    }
    return hit ?? null;
  };

  for (const tag of classified) {
    // Never CDN-identify an already-recognized library or an obfuscated file - the
    // latter must not be laundered into the trusted family, minified or readable.
    if (tag.library || tag.obfuscation.fail) {
      continue;
    }
    const buf = addon.files.get(tag.file);
    if (!buf) {
      continue;
    }
    // Try to recognise: an unidentified MINIFIED bundle (which minified-code would
    // otherwise reject), OR a large READABLE file (>= CDN_LOOKUP_READABLE_MIN_BYTES) -
    // a library shipped un-minified (e.g. pdf.mjs), so it is excluded from content
    // analysis instead of scanned as authored code. A small readable file is the
    // developer's own source, so skip it. (Unlike the free local Mozilla hash DB, which
    // matches any file, a CDN lookup is a network request that fingerprints the file's
    // hash to a third party - hence the size floor, to keep it off small authored files.)
    // A file below the classification floor is too small to be a library release (the
    // reason the local hash lookup is floored too), so a lookup could only fingerprint
    // it - which is the one thing the size floor above exists to prevent. `minified`
    // waives the READABLE floor, not this one: it is asked at every size, so
    // without this a 700-byte first-party chunk would be hashed to a third party.
    if (buf.length < MIN_CLASSIFY_BYTES) {
      continue;
    }
    if (!tag.minified && buf.length < CDN_LOOKUP_READABLE_MIN_BYTES) {
      continue;
    }
    const hit = await hitFor(buf);
    if (!hit) {
      continue;
    }

    // Apply the same popularity trust bar a declared VENDOR/package.json source
    // gets: jsDelivr is uncurated (unlike the Mozilla hash DB, whose membership IS
    // the popularity signal), so an obscure or author-published package found here
    // must not be silently accepted. Looked up fresh each run (popularity is
    // time-varying, so it is kept only in the run's cache, src/vendor/popularity-cache.js,
    // never with the hash hit). A package with no reading
    // counts as not-popular, and a lookup that got no answer ends the review
    // (src/util/net.js).
    //
    // The run's memo is shared with the vendor step rather than kept here: both ask
    // about packages, per FILE, against a host that refuses a burst - so what
    // matters is that a package is asked about once per REVIEW, not once per asker.
    const popular = await isPopular(
      sourceOf(hit),
      net,
      addon.vendor?.popularity
    );
    if (!popular && !packageMatchesFile(hit.name, tag.file)) {
      // A not-popular package whose name does not match the file is not "the
      // upstream" of that file - it merely republishes the same bytes (a vendored
      // copy). Discard the hit entirely, as if the lookup had missed, so the file
      // is not misattributed: it falls through to the regular minified-code /
      // authored-source handling.
      debug(
        `CDN hit for ${tag.file} discarded: ${hit.name}@${hit.version} is not popular and its name does not match the file`
      );
      continue;
    }

    // Identified by content: keep the release id (for the OSV audit) and the
    // jsDelivr source URL either way.
    tag.libraryId = { name: hit.name, version: hit.version };
    tag.cdn = { url: cdnUrl(hit), type: hit.type, popular };
    debug(`CDN-identified ${tag.file} as ${hit.name}@${hit.version}`);

    if (popular) {
      // Popular -> trusted vendored family (like a Mozilla hash match): excluded
      // from scanning, surfaced by find-lib-on-cdn ("declare it"), OSV-audited.
      tag.library = true;
      nonAuthored.add(tag.file);
    } else {
      // Not popular (but name-matching) -> identified but UNtrusted: it does not earn
      // the review exemption.
      // markUntrusted routes it by readability: a minified/obfuscated hit is unreadable,
      // so it stays in the non-authored skip set and untrusted-minified-library rejects
      // it. A readable hit is reviewed as authored code and untrusted-library flags it
      // (info). Either way libraryId is kept for the OSV audit.
      tag.untrusted = true;
      markUntrusted(addon, {
        file: tag.file,
        source: tag.cdn.url,
        name: `${hit.name} ${hit.version}`,
        unreadable: tag.minified || tag.obfuscation.fail,
      });
    }
  }

  // A WebAssembly module: the same lookup and the same popularity bar, but only a POPULAR
  // release vouches for it. A module is never read, so naming an obscure package as its
  // source would vouch for nothing: an identified but untrusted module is judged as a black
  // box like any other (src/checks/rules/wasm-module.js). The size floor is the one above.
  for (const tag of addon.bundled.wasm) {
    const buf = tag.library ? null : addon.files.get(tag.file);
    if (!buf || buf.length < MIN_CLASSIFY_BYTES) {
      continue;
    }
    const hit = await hitFor(buf);
    if (
      !hit ||
      !(await isPopular(sourceOf(hit), net, addon.vendor?.popularity))
    ) {
      continue;
    }
    tag.library = true;
    tag.libraryId = { name: hit.name, version: hit.version };
    tag.cdn = { url: cdnUrl(hit), type: hit.type, popular: true };
    debug(`CDN-identified ${tag.file} as ${hit.name}@${hit.version}`);
  }

  if (dirty) {
    saveCache(cacheDir, cache);
  }
}

/**
 * The package a lookup hit names, as the popularity check takes it.
 * @param {CdnHit} hit
 * @returns {{kind: "github", repo: string} | {kind: "npm", pkg: string}}
 */
function sourceOf(hit) {
  return hit.type === "gh"
    ? { kind: "github", repo: hit.name }
    : { kind: "npm", pkg: hit.name };
}

/**
 * Does the package plausibly own the bundled file, judged by name alone? Both sides
 * are reduced to a canonical stem and compared for EQUALITY - a deterministic test,
 * not a similarity score:
 *   - package: the npm scope / GitHub owner is dropped ("@me/obscure" -> "obscure",
 *     "owner/widget" -> "widget").
 *   - file: the basename loses its JS extension, then any chain of build-variant
 *     suffixes ("fuse.slim.min.js" -> "fuse") and a trailing version segment
 *     ("jquery-3.7.1" -> "jquery").
 *   - both: lowercased, separators stripped, and a trailing "js" dropped, so
 *     "fuse.min.js" matches the package "fuse.js" and "day.min.js" matches "dayjs".
 * Only consulted for NOT-popular hits (see resolveCdnLibraries). Popular packages
 * legitimately serve files named unlike themselves (pdf.mjs from pdfjs-dist).
 * @param {string} pkgName @param {string} file
 * @returns {boolean}
 */
function packageMatchesFile(pkgName, file) {
  const canon = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .replace(/js$/, "");
  let stem = path.posix.basename(file).toLowerCase();
  const ext = [".js", ".mjs", ".cjs"].find((e) => stem.endsWith(e));
  if (ext) {
    stem = stem.slice(0, -ext.length);
  }
  for (;;) {
    const suffix = BUILD_SUFFIXES.find((w) => stem.endsWith(w));
    if (!suffix) {
      break;
    }
    stem = stem.slice(0, -suffix.length);
  }
  return canon(stripVersionSuffix(stem)) === canon(pkgName.split("/").pop());
}

// The build-flavour suffixes a distributed file name carries before its extension.
const BUILD_SUFFIXES = [
  "min",
  "slim",
  "umd",
  "esm",
  "iife",
  "bundle",
  "prod",
  "production",
  "dev",
  "development",
  "global",
  "browser",
].map((w) => `.${w}`);

/**
 * One hash lookup against jsDelivr, as one of two outcomes:
 *   - "hit"   {hit}  - identified, and the caller keeps it (a file hash maps to one
 *                      release forever, so a positive is immutable).
 *   - "miss"         - HTTP 404 ("Couldn't find <hash>"): the bytes are not
 *                      published, as far as the host says today. Never kept: a 404
 *                      can be a passing fault too, and is asked again next run.
 * Any other failure is a fault of our own, and propagates.
 * No answer at all - offline, a refusal past the retries, a timeout, a body that is not
 * JSON - is not an outcome here: it ends the review (src/util/net.js), because a lookup
 * that went unanswered would leave a library unidentified for no reason the reviewer is
 * told. A 404 is read off the status the fetch stamps on its error.
 * @param {VendorNet} net @param {string} hash
 * @param {import("../util/net.js").SeededResponse} [seeded]  A test's stand-in for the host.
 * @returns {Promise<{state: "hit"|"miss", hit?: CdnHit}>}
 */
async function lookupHash(net, hash, seeded) {
  try {
    const j = await net.fetchJson(`${CDN_LOOKUP_URL}${hash}`, seeded);
    if (
      j &&
      typeof j.name === "string" &&
      j.name &&
      typeof j.version === "string" &&
      j.version
    ) {
      return {
        state: "hit",
        hit: {
          type: j.type,
          name: j.name,
          version: j.version,
          file: j.file ?? "",
        },
      };
    }
    // 2xx with an unexpected shape: read as a miss.
    debug(`CDN lookup unexpected response for ${hash}`);
    return { state: "miss" };
  } catch (err) {
    // A 404 is jsDelivr's answer that it has no such file. Anything else here is no answer
    // (thrown fatal by src/util/net.js) or a fault of our own, and neither may read as one.
    if (err.status !== 404) {
      throw err;
    }
    debug(`CDN lookup miss for ${hash}: ${err.message}`);
    return { state: "miss" };
  }
}

/**
 * Whether a cache entry is a hit: a CdnHit naming a package and a version.
 * @param {unknown} entry
 * @returns {boolean}
 */
function isCachedHit(entry) {
  return (
    Boolean(entry) &&
    typeof entry.name === "string" &&
    typeof entry.version === "string" &&
    entry.name !== "" &&
    entry.version !== ""
  );
}

/** The on-disk cache file: a `{ "<sha256>": CdnHit | {fake: SeededResponse} }` JSON map. */
function cacheFile(cacheDir) {
  return path.join(cacheDir, "jsdelivr-hash-lookup.json");
}

/**
 * Load the hash->result cache, or an empty map when absent/corrupt.
 * @param {string} cacheDir
 * @returns {Record<string, CdnHit|{fake: object}>}
 */
function loadCache(cacheDir) {
  try {
    return parseJson(fs.readFileSync(cacheFile(cacheDir), "utf8"));
  } catch (err) {
    rethrowIfFatal(err);
    return {};
  }
}

/**
 * Persist the cache. Best-effort: a write failure is non-fatal (the lookups just
 * aren't cached for next run).
 * @param {string} cacheDir
 * @param {Record<string, CdnHit|{fake: object}>} cache
 */
function saveCache(cacheDir, cache) {
  try {
    writeFileAtomic(cacheFile(cacheDir), JSON.stringify(cache));
  } catch (err) {
    debug(`Could not write CDN lookup cache: ${err.message}`);
  }
}
