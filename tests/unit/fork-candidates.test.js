// Unit tests for the fork candidates: the ATN add-on catalog, cached and fetched
// (src/lib/ext-catalog.js), and the name matching against it (src/lib/fork-candidates.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { seedDownload } from "../seed-caches.js";
import { DAY_MS } from "../../src/util/cache-age.js";
import { EXT_CATALOG_URL } from "../../src/config.js";
import {
  cachedCatalogPath,
  lacksSlugs,
  parseCatalog,
  resolveExtCatalog,
} from "../../src/lib/ext-catalog.js";
import {
  declaredId,
  forkCandidates,
  sameName,
} from "../../src/lib/fork-candidates.js";

/** A catalog's text, from its add-ons. */
const catalogText = (addons) => JSON.stringify({ generated: 1, addons });

/** A catalog cache dir of its own, removed after the test. */
function cacheDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-catalog-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Date `file` back two days, past the one-day age rule. */
function makeStale(file) {
  const old = new Date(Date.now() - 2 * DAY_MS);
  fs.utimesSync(file, old, old);
}

// The catalog the matching tests read: the originals the examples name, beside names made
// of words many add-ons use. Every add-on has a slug, here the start of its id.
const CATALOG = [
  { id: "uBlock0@raymondhill.net", name: "uBlock Origin" },
  { id: "{8845E3B3-E8FB-40E2-95E9-EC40294818C4}", name: "Quicktext" },
  {
    id: "quicktext.scripts@community.jobisoft.de",
    name: "Quicktext Community Scripts",
  },
  { id: "colored-diffs@x", name: "Colored Diffs" },
  { id: "mail-merge@x", name: "Mail Merge" },
  { id: "pro@thunderbird.net", name: "Thunderbird Pro" },
  { id: "nextcloud@x", name: "Nextcloud for Thunderbird" },
  { id: "quicktext-lite@x", name: "Quicktext Lite" },
  { id: "owl@x", name: "Owl for Exchange" },
  { id: "dsbcc@x", name: "DS-BCC" },
  { id: "emoji@x", name: "Emoji" },
  { id: "about-me@x", name: "About Me" },
  { id: "send-later@x", name: "Send Later" },
  { id: "suite-pro@x", name: "Suite Pro" },
  // "mail" and "tools" in more than FORK_NAME_RARE_MAX names: no rare word.
  ...Array.from({ length: 6 }, (_, i) => ({
    id: `mail-tools-${i}@x`,
    name: `Mail Tools ${"ABCDEF"[i]}`,
  })),
  { id: "mail-tools@x", name: "Mail Tools" },
].map((addon) => ({ ...addon, slug: addon.id.split("@")[0] }));

/** The names of the candidates, which is what most of the matching tests compare. */
const candidatesOf = (names, ownId = null) =>
  forkCandidates({ names, catalog: CATALOG, ownId }).map((c) => c.name);

test("a name that is an add-on's on ATN makes it a candidate", () => {
  assert.deepEqual(candidatesOf(["uBlock Origin"]), ["uBlock Origin"]);
});

// One direction only: the catalog name contained in the submission's.
test("a catalog name contained in the submission's is a candidate, not the reverse", () => {
  assert.deepEqual(candidatesOf(["Quicktext Lite"], "quicktext-lite@x"), [
    "Quicktext",
  ]);
  assert.deepEqual(
    candidatesOf(["Quicktext"], "{8845E3B3-E8FB-40E2-95E9-EC40294818C4}"),
    []
  );
});

test("the submission's own catalog entry is never a candidate", () => {
  assert.deepEqual(
    candidatesOf(["uBlock Origin"], "uBlock0@raymondhill.net"),
    []
  );
});

test("every word of the catalog name has to be there, not one of them", () => {
  assert.deepEqual(candidatesOf(["Colored Folders + Icons"]), []);
  assert.deepEqual(candidatesOf(["Merge Folders"]), []);
  assert.deepEqual(candidatesOf(["Mail Merge for Thunderbird"]), [
    "Mail Merge",
  ]);
});

// "for Thunderbird" goes with the words after "for". Anywhere else "Thunderbird" is a word of
// the name like any other, so "Thunderbird Pro" needs it.
test("Thunderbird is no special word", () => {
  assert.deepEqual(candidatesOf(["Nextcloud Talk"]), [
    "Nextcloud for Thunderbird",
  ]);
  assert.deepEqual(candidatesOf(["CPS Test Pro"]), []);
});

// What an add-on is for names no add-on: "Nextcloud" is the service both work with.
test("the words after 'for' are left out of each name", () => {
  assert.deepEqual(candidatesOf(["Cloud Attachment for Nextcloud"]), []);
  assert.deepEqual(candidatesOf(["Owl Next", "My Owl"]), ["Owl for Exchange"]);
});

test("a hyphen keeps a word whole", () => {
  assert.deepEqual(candidatesOf(["DS-BCC Plus"]), ["DS-BCC"]);
  assert.deepEqual(candidatesOf(["DS BCC"]), []);
});

// "for" touching a hyphen is part of a word, and a hyphen inside a word does not end what an
// add-on is for. A spaced hyphen does.
test("a hyphen keeps a word whole around 'for' too", () => {
  assert.deepEqual(candidatesOf(["Send-for-Later"]), []);
  assert.deepEqual(candidatesOf(["Send Later Pro for Thunderbird"]), [
    "Send Later",
  ]);
  assert.deepEqual(candidatesOf(["Contacts for G-Suite Pro"]), []);
  assert.deepEqual(candidatesOf(["Suite Pro Contacts - for Thunderbird"]), [
    "Suite Pro",
  ]);
});

// "mail" and "tools" are in more than FORK_NAME_RARE_MAX catalog names: filler words, which
// the catalog itself decides. The English stopwords are left out of every name.
test("a catalog name of filler or joining words alone is found only by the same name", () => {
  assert.deepEqual(candidatesOf(["Mail Tools Deluxe"]), []);
  assert.deepEqual(candidatesOf(["MAIL  Tools"]), ["Mail Tools"]);
  assert.deepEqual(candidatesOf(["All About Me"]), []);
  assert.deepEqual(candidatesOf(["About Me"]), ["About Me"]);
});

// Nothing is left out for the same name, so "Emoji for Thunderbird" extends "Emoji" and is
// not the same name.
test("the same name ignores case and spacing, and nothing else", () => {
  assert.equal(sameName(" GMail  Labels", "Gmail Labels"), true);
  assert.equal(sameName("Emoji for Thunderbird", "Emoji"), false);
  assert.deepEqual(candidatesOf(["Emoji for Thunderbird"]), ["Emoji"]);
});

test("names are compared case-blind and compatibility-normalized", () => {
  assert.deepEqual(candidatesOf(["UBLOCK ORIGIN"]), ["uBlock Origin"]);
  assert.deepEqual(
    forkCandidates({
      names: ["uBlock₀ Lite"],
      catalog: [{ id: "x@y", name: "uBlock0", slug: "ublock0" }],
      ownId: null,
    }),
    [{ name: "uBlock0", slug: "ublock0" }]
  );
});

// Two add-ons on ATN can share a name, never a slug: each is a candidate of its own.
test("two catalog add-ons sharing a name are two candidates, each with its slug", () => {
  assert.deepEqual(
    forkCandidates({
      names: ["Emoji"],
      catalog: [
        { id: "emoji@ganss.org", name: "Emoji", slug: "emojiaddin" },
        { id: "emoji@saveriomorelli.com", name: "Emoji", slug: "emoji-sav" },
      ],
      ownId: null,
    }),
    [
      { name: "Emoji", slug: "emoji-sav" },
      { name: "Emoji", slug: "emojiaddin" },
    ]
  );
  // An update of one of them is matched against the other one only.
  assert.deepEqual(
    forkCandidates({
      names: ["Emoji"],
      catalog: [
        { id: "emoji@ganss.org", name: "Emoji", slug: "emojiaddin" },
        { id: "emoji@saveriomorelli.com", name: "Emoji", slug: "emoji-sav" },
      ],
      ownId: "emoji@ganss.org",
    }),
    [{ name: "Emoji", slug: "emoji-sav" }]
  );
});

test("every name the submission states is matched, each candidate once", () => {
  assert.deepEqual(
    candidatesOf(["My Blocker", "uBlock Origin", "uBlock Origin (Quicktext)"]),
    ["Quicktext", "uBlock Origin"]
  );
});

test("the declared id is read from either gecko key", () => {
  assert.equal(
    declaredId({ browser_specific_settings: { gecko: { id: "a@b" } } }),
    "a@b"
  );
  assert.equal(declaredId({ applications: { gecko: { id: "c@d" } } }), "c@d");
  assert.equal(declaredId({}), null);
  assert.equal(declaredId(null), null);
});

test("parseCatalog keeps the add-ons with an id and a name, or reads nothing", () => {
  assert.deepEqual(
    parseCatalog(
      catalogText([
        { id: "a@b", name: "A", slug: "a", icons: {} },
        { id: "c@d" },
        { name: "E" },
      ])
    ),
    [{ id: "a@b", name: "A", slug: "a" }]
  );
  // An add-on without a slug is read without one, and lacksSlugs tells the catalog apart.
  const slugless = parseCatalog(catalogText([{ id: "a@b", name: "A" }]));
  assert.deepEqual(slugless, [{ id: "a@b", name: "A" }]);
  assert.equal(lacksSlugs(slugless), true);
  assert.equal(lacksSlugs(CATALOG), false);
  assert.equal(parseCatalog("<html>maintenance</html>"), null);
  assert.equal(parseCatalog(catalogText([])), null);
  assert.equal(parseCatalog(JSON.stringify({ addons: "x" })), null);
});

// A fresh cache is used without a request: nothing is seeded, so the switched-off network
// refuses any request here, which fails the test.
test("a fresh catalog is used without a request", async (t) => {
  const dir = cacheDir(t);
  fs.writeFileSync(cachedCatalogPath(dir), catalogText(CATALOG));
  assert.deepEqual(await resolveExtCatalog({ cacheDir: dir }), CATALOG);
});

test("a catalog older than a day is downloaded again and kept", async (t) => {
  const dir = cacheDir(t);
  const cached = cachedCatalogPath(dir);
  fs.writeFileSync(
    cached,
    catalogText([{ id: "old@x", name: "Old", slug: "old" }])
  );
  makeStale(cached);
  await assert.rejects(resolveExtCatalog({ cacheDir: dir }), (err) =>
    err.message.includes(`network request in a test: ${EXT_CATALOG_URL}`)
  );
  seedDownload(cached, {
    status: 200,
    body: catalogText([{ id: "new@x", name: "New", slug: "new" }]),
  });
  makeStale(cached);
  assert.deepEqual(await resolveExtCatalog({ cacheDir: dir }), [
    { id: "new@x", name: "New", slug: "new" },
  ]);
  assert.match(fs.readFileSync(cached, "utf8"), /"new@x"/, "cache rewritten");
});

// A copy cached before all.json carried slugs is downloaded again, however fresh.
test("a cached catalog without slugs is downloaded again", async (t) => {
  const dir = cacheDir(t);
  const cached = cachedCatalogPath(dir);
  fs.writeFileSync(cached, catalogText([{ id: "old@x", name: "Old" }]));
  seedDownload(cached, {
    status: 200,
    body: catalogText([{ id: "new@x", name: "New", slug: "new" }]),
  });
  assert.deepEqual(await resolveExtCatalog({ cacheDir: dir }), [
    { id: "new@x", name: "New", slug: "new" },
  ]);
});

// A catalog without slugs is not one this linter reads: it ends the run, and is not kept.
test("a downloaded catalog without slugs ends the run", async (t) => {
  const dir = cacheDir(t);
  const cached = cachedCatalogPath(dir);
  seedDownload(cached, {
    status: 200,
    body: catalogText([{ id: "new@x", name: "New" }]),
  });
  await assert.rejects(resolveExtCatalog({ cacheDir: dir }), (err) =>
    err.message.includes("without a slug")
  );
  // The seed stays where it was put, so the catalog without slugs was not written over it.
  assert.match(fs.readFileSync(cached, "utf8"), /^\{"fake":/, "nothing cached");
});

// The one download the review can do without: each way of not getting it is no catalog, and
// the fork question is then asked plain. Nothing of a failure is kept.
for (const [what, response] of [
  ["no answer", { status: 503 }],
  ["a 404", { status: 404 }],
  ["no network", { fail: "ENOTFOUND", probe: { fail: "ENOTFOUND" } }],
  [
    "a body that is no catalog",
    { status: 200, body: "<html>maintenance</html>" },
  ],
]) {
  test(`a catalog download that gets ${what} is no catalog, and no exit`, async (t) => {
    const dir = cacheDir(t);
    seedDownload(cachedCatalogPath(dir), response);
    assert.equal(await resolveExtCatalog({ cacheDir: dir }), null);
  });
}

// The one-day rule every cache is held to: a stale copy whose refresh fails is not used.
test("a stale catalog whose refresh gets no answer is no catalog", async (t) => {
  const dir = cacheDir(t);
  const cached = cachedCatalogPath(dir);
  seedDownload(cached, { status: 503 });
  makeStale(cached);
  assert.equal(await resolveExtCatalog({ cacheDir: dir }), null);
});
