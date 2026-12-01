// What a submission folder says about the add-on's ATN listing (src/addon/listing.js): the
// `listing/info.json` the ATN review collector writes, and the files it saves beside it.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readListing } from "../../src/addon/listing.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "wxl-listing-"));

const INFO = {
  formatVersion: 1,
  complete: true,
  slug: "word-tally",
  type: "Extension",
  reviewUrl: "https://addons.thunderbird.net/en-US/reviewers/review/word-tally",
  version: "1.2.0",
  requiresPayment: false,
  privacyPolicy: true,
  listingLanguages: ["de", "en-us"],
  screenshotCount: 3,
  files: {
    icon: "saved",
    privacyPolicy: "saved",
    listings: { "en-us": "saved", "en-gb": "saved" },
  },
};

/**
 * A submission folder with `listing/info.json` and the files named.
 * @param {object} info  Written as `listing/info.json`, or not at all where null.
 * @param {string[]} files  Paths below the folder.
 * @returns {string}
 */
function folder(info, files = []) {
  const dir = tmp();
  if (info !== null) {
    fs.mkdirSync(path.join(dir, "listing"));
    fs.writeFileSync(
      path.join(dir, "listing", "info.json"),
      JSON.stringify(info)
    );
  }
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "x");
  }
  return dir;
}

// The facts are read, and the names the pages show (none here, the pages show no heading).
// Everything else in the files is the agent's to read, in the folder the Review Details name,
// so nothing here names them.
test("every fact of a complete folder is read", () => {
  const dir = folder(INFO, [
    "listing/locales/en-us.html",
    "listing/locales/de.html",
    "listing/icon.png",
  ]);
  assert.deepEqual(readListing(dir, "1.2.0"), {
    folder: path.join(dir, "listing"),
    theme: false,
    englishListing: true,
    screenshotCount: 3,
    requiresPayment: false,
    noIcon: false,
    reviewUrl:
      "https://addons.thunderbird.net/en-US/reviewers/review/word-tally",
    names: [],
  });
});

// The listing's names: the one info.json gives, and the one each locale page shows in its
// heading's itemprop="name" span, character references read, each name once. A page with no
// such heading adds none.
test("the listing's names are read from info.json and each locale page", () => {
  const dir = folder({ ...INFO, name: "Word Tally" });
  const page = (name) =>
    `<html><body><div>\n        <h1 class="addon">\n          <span itemprop="name">${name}</span>\n` +
    `          <span class="version-number" itemprop="version">1.2.0</span>\n        </h1></div></body></html>`;
  const locales = path.join(dir, "listing", "locales");
  fs.mkdirSync(locales);
  fs.writeFileSync(path.join(locales, "en-us.html"), page("Word Tally"));
  fs.writeFileSync(
    path.join(locales, "de.html"),
    page("Wörter &amp; Zähler (Word Tally)")
  );
  fs.writeFileSync(path.join(locales, "fr.html"), page("Compteur d&#39;mots"));
  fs.writeFileSync(path.join(locales, "it.html"), "<html><body></body></html>");
  assert.deepEqual(readListing(dir, "1.2.0").names, [
    "Word Tally",
    "Wörter & Zähler (Word Tally)",
    "Compteur d'mots",
  ]);
});

// A field the collector could not read is null, never read as "the listing has none".
test("an unread field is null, never none", () => {
  const dir = folder({
    ...INFO,
    type: null,
    requiresPayment: null,
    listingLanguages: null,
    screenshotCount: null,
  });
  const listing = readListing(dir, "1.2.0");
  assert.equal(listing.theme, null);
  assert.equal(listing.requiresPayment, null);
  assert.equal(listing.englishListing, null);
  assert.equal(listing.screenshotCount, null);
  // A listing has texts in one language at least: an empty list was not read.
  assert.equal(
    readListing(folder({ ...INFO, listingLanguages: [] }), "1.2.0")
      .englishListing,
    null
  );
});

// The collector writes "none" only for what the site showed it has not. A download that
// failed, or one not yet tried, says nothing about the listing.
test("only an icon the site showed to be missing is no icon", () => {
  const noIcon = (files) =>
    readListing(folder({ ...INFO, files }), "1.2.0").noIcon;
  assert.equal(noIcon({ ...INFO.files, icon: "none" }), true);
  for (const icon of ["saved", "failed", "pending", undefined]) {
    assert.equal(noIcon({ ...INFO.files, icon }), false, String(icon));
  }
  assert.equal(noIcon(null), false);
  assert.equal(noIcon(undefined), false);
});

test("a theme is told by the type the queue lists it with", () => {
  assert.equal(
    readListing(folder({ ...INFO, type: "Theme" }), "1.2.0").theme,
    true
  );
  assert.equal(
    readListing(folder({ ...INFO, type: "Dictionary" }), "1.2.0").theme,
    null
  );
});

// The review page is printed as a link: only an https address that nothing in it ends early.
test("the review page is taken only as an https link", () => {
  for (const url of [
    "http://addons.thunderbird.net/r",
    "https://a.example/r) [x](https://evil.example",
    "https://a.example/r x",
    42,
  ]) {
    assert.equal(
      readListing(folder({ ...INFO, reviewUrl: url }), "1.2.0").reviewUrl,
      null,
      String(url)
    );
  }
});

test("a listing with no English language is told", () => {
  const listing = readListing(
    folder({ ...INFO, listingLanguages: ["de", "FR"] }),
    "1.2.0"
  );
  assert.equal(listing.englishListing, false);
  assert.equal(
    readListing(folder({ ...INFO, listingLanguages: ["en"] }), "1.2.0")
      .englishListing,
    true
  );
});

test("no listing is read from a folder that does not record one for this version", () => {
  assert.equal(readListing(null, "1.2.0"), null);
  assert.equal(readListing(folder(null), "1.2.0"), null);
  const broken = tmp();
  fs.mkdirSync(path.join(broken, "listing"));
  fs.writeFileSync(path.join(broken, "listing", "info.json"), "{");
  assert.equal(readListing(broken, "1.2.0"), null);
  assert.equal(
    readListing(folder({ ...INFO, formatVersion: 2 }), "1.2.0"),
    null
  );
  // About another version of the add-on.
  assert.equal(readListing(folder(INFO), "1.2.1"), null);
  assert.equal(readListing(folder(INFO), null), null);
});

// The collector writes the listing into the submission folder's `listing/` folder. An
// `info.json` beside the .xpi is the old layout, which is not read.
test("an info.json at the submission folder's root is not read", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify(INFO));
  assert.equal(readListing(dir, "1.2.0"), null);
});
