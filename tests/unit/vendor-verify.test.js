// Unit tests for vendor verification: source classification (pure), the network
// batch verifyVendor (fetch + EOL-tolerant compare + popularity + package.json
// file matching, answered from seeded caches), and each of the vendor checks
// reading the precomputed addon.vendor store. No real network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { withManifest } from "./manifest-ctx.js";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";

import { classifySource } from "../../src/vendor/sources.js";
import { VENDOR_TRUSTED_HOSTS } from "../../src/config.js";
import {
  verifyVendor,
  verifyVendorDeclarations,
  verifyScaDependencies,
  auditIdentifiedLibraries,
  isPopular,
  defaultNet,
} from "../../src/vendor/verify.js";
import {
  observed,
  osvEntries,
  seedWorkCache,
  seeded,
  seededNet,
} from "../seed-caches.js";
import { withRunCache } from "../../src/vendor/run-cache.js";
import { runCache } from "../../src/util/dest.js";
import {
  VENDOR_FETCH_MAX_BYTES,
  VENDOR_GITHUB_REPOS_API,
  VENDOR_NPM_DOWNLOADS_API,
  VENDOR_OSV_API,
  VENDOR_OSV_BATCH_API,
  VENDOR_OSV_VULN_API,
} from "../../src/config.js";

import {
  NetworkGoneError,
  NoAnswerError,
  setNetworkPacing,
} from "../../src/util/net.js";
import { parseLibraryBlocks } from "../../src/lib/library-blocks.js";
import xpiLockFileMissing from "../../src/checks/rules/xpi-lock-file-missing.js";
import xpiLockFileInvalid from "../../src/checks/rules/xpi-lock-file-invalid.js";
import unpinnedVendorSource from "../../src/checks/rules/unpinned-vendor-source.js";
import vendorModified from "../../src/checks/rules/vendor-modified.js";
import missingVendorFile from "../../src/checks/rules/missing-vendor-file.js";
import vendorVulnerable from "../../src/checks/rules/vendor-vulnerable.js";
import vendorVulnUnknown from "../../src/checks/rules/vendor-vuln-unknown.js";
import vendorUnparseable from "../../src/checks/rules/vendor-unparseable.js";
import { applyUnverifiedVendor } from "../../src/lib/bundled.js";
import { normalizedSha256 } from "../../src/normalize/hash.js";
import { makeTgz } from "./tarball-fixture.js";

// Every request here is answered from a seeded cache, each failure as a seeded response
// played through the transport, and so through the gate. Zeroed so the gate never waits. Its
// own behaviour is asserted in tests/unit/net.test.js.
setNetworkPacing({ intervalMs: 0, backoffMs: 0 });

// ---- classifySource (no network) ----
test("classifySource recognizes the trusted hosts and pinned refs", async () => {
  const npm = classifySource(
    "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js"
  );
  assert.deepEqual(
    [npm.trusted, npm.pinned, npm.kind, npm.pkg],
    [true, true, "npm", "jszip"]
  );
  const gh = classifySource(
    "https://cdn.jsdelivr.net/gh/javve/list.js@v2.3.1/dist/list.js"
  );
  assert.deepEqual(
    [gh.trusted, gh.pinned, gh.kind, gh.repo, gh.ref],
    [true, true, "github", "javve/list.js", "v2.3.1"]
  );
  // A raw.githubusercontent URL also exposes the ref (the audit derives the
  // version from it).
  const raw = classifySource(
    "https://raw.githubusercontent.com/moment/moment/2.29.1/min/moment.min.js"
  );
  assert.deepEqual([raw.repo, raw.ref], ["moment/moment", "2.29.1"]);
});

// GitHub also serves raw files with a fully-qualified refs/(tags|heads)/<ref>
// path. The real ref must be read from it (not the literal "refs") so a version
// tag is recognized as pinned.
test("classifySource reads the ref from a refs/tags raw.githubusercontent URL", async () => {
  const tag = classifySource(
    "https://raw.githubusercontent.com/Stuk/jszip/refs/tags/v3.10.1/dist/jszip.js"
  );
  assert.deepEqual(
    [tag.repo, tag.ref, tag.pinned],
    ["Stuk/jszip", "v3.10.1", true]
  );
  // A refs/heads/<branch> URL exposes the branch name and stays unpinned.
  const branch = classifySource(
    "https://raw.githubusercontent.com/o/r/refs/heads/main/x.js"
  );
  assert.deepEqual([branch.ref, branch.pinned], ["main", false]);
});

// What the URL says the ref is decides it. A tag is pinned whatever its name and a branch
// never is, a version-shaped one included. A short form says neither, so its answer is the
// one by shape until GitHub is asked (refUnsure), unless it is a full commit SHA.
test("classifySource pins a tag of any name, never a branch, and marks a short ref unsure", async () => {
  const at = (url) => {
    const s = classifySource(url);
    return [s.ref, s.pinned, s.refUnsure];
  };
  assert.deepEqual(
    at("https://raw.githubusercontent.com/o/r/refs/tags/jquery-3.6.0/x.js"),
    ["jquery-3.6.0", true, false]
  );
  assert.deepEqual(
    at("https://raw.githubusercontent.com/o/r/refs/heads/v3.0/x.js"),
    ["v3.0", false, false]
  );
  assert.deepEqual(
    at("https://raw.githubusercontent.com/o/r/jquery-3.6.0/x.js"),
    ["jquery-3.6.0", false, true]
  );
  assert.deepEqual(at("https://github.com/o/r/blob/v3.0/x.js"), [
    "v3.0",
    true,
    true,
  ]);
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(at(`https://cdn.jsdelivr.net/gh/o/r@${sha}/x.js`), [
    sha,
    true,
    false,
  ]);
});

test("classifySource rejects untrusted hosts, non-https, and mutable refs", async () => {
  assert.equal(classifySource("https://evil.example.com/x.js").trusted, false);
  // cdnjs is not an accepted source (a cdnjs lib is always on npm/github). Such a
  // URL is untrusted and routes to manual review.
  assert.equal(
    classifySource(
      "https://cdnjs.cloudflare.com/ajax/libs/jsdiff/7.0.0/diff.js"
    ).trusted,
    false
  );
  assert.equal(
    classifySource("http://unpkg.com/jszip@1.0.0/x.js").trusted,
    false
  );
  assert.equal(
    classifySource("https://raw.githubusercontent.com/o/r/main/x.js").pinned,
    false
  );
  assert.equal(classifySource("https://unpkg.com/foo/x.js").pinned, false);
});

// An npm source is pinned only by one full semver release: a partial version or an x-range
// is served as the newest matching release, which can change after review.
test("classifySource leaves a partial or ranged npm version unpinned", async () => {
  for (const v of ["3", "3.6", "1.x", "latest"]) {
    const s = classifySource(`https://unpkg.com/x@${v}/dist/x.js`);
    assert.deepEqual([s.trusted, s.pinned, s.version], [true, false, v], v);
  }
  assert.equal(
    classifySource("https://unpkg.com/x@3.6.0/dist/x.js").pinned,
    true
  );
});

test("classifySource recognizes an npm-registry tarball (whole-package source)", async () => {
  const t = classifySource(
    "https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz"
  );
  assert.deepEqual(
    [t.trusted, t.pinned, t.tarball, t.kind, t.pkg, t.version],
    [true, true, true, "npm", "ical.js", "2.2.1"]
  );
  // Scoped package: /@scope/name/-/name-<ver>.tgz.
  const s = classifySource("https://registry.npmjs.org/@a/b/-/b-1.2.3.tgz");
  assert.deepEqual([s.tarball, s.pkg, s.version], [true, "@a/b", "1.2.3"]);
  // A non-tarball registry URL (e.g. the packument) is not a usable source.
  assert.equal(
    classifySource("https://registry.npmjs.org/ical.js").trusted,
    false
  );
});

// A github.com/.../blob/<ref>/... URL is an accepted INPUT host: it is rewritten
// to a raw.githubusercontent.com URL (the real fetch host) and classified github.
test("classifySource accepts a github.com blob URL, rewriting it to raw", async () => {
  const gh = classifySource(
    "https://github.com/moment/moment/blob/2.29.1/min/moment.min.js"
  );
  assert.deepEqual(
    [gh.trusted, gh.pinned, gh.kind, gh.repo, gh.ref],
    [true, true, "github", "moment/moment", "2.29.1"]
  );
  assert.equal(
    gh.rawUrl,
    "https://raw.githubusercontent.com/moment/moment/2.29.1/min/moment.min.js"
  );
  // A non-blob github.com URL is not a usable source.
  assert.equal(
    classifySource("https://github.com/moment/moment").trusted,
    false
  );
});

// Every fetch host in the config allowlist has a parser, so classifySource and
// config.js VENDOR_TRUSTED_HOSTS cannot silently drift apart.
test("every VENDOR_TRUSTED_HOSTS host classifies a pinned URL as trusted", async () => {
  const sample = {
    "unpkg.com": "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js",
    "cdn.jsdelivr.net":
      "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js",
    "raw.githubusercontent.com":
      "https://raw.githubusercontent.com/moment/moment/2.29.1/min/moment.min.js",
    "registry.npmjs.org":
      "https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz",
  };
  for (const host of VENDOR_TRUSTED_HOSTS) {
    assert.ok(sample[host], `add a sample URL for new trusted host ${host}`);
    assert.equal(classifySource(sample[host]).trusted, true, host);
  }
});

// ---- verifyVendor (answered from seeded caches) ----

// Build an addon with files, plus a vendor store as resolveVendor would leave it.
function addonWith(files, vendor) {
  const map = new Map(
    Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
  );
  // A bundled store so verifyVendor's post-pass can record not-popular files as
  // untrusted (markUntrusted). The auditIdentifiedLibraries tests overwrite it.
  return {
    files: map,
    vendor,
    bundled: { classified: [], nonAuthored: new Set(), untrusted: [] },
  };
}

// The requests a review sent (observed) to one endpoint, by the URL's start.
const sentTo = (sent, prefix) => sent.filter((r) => r.url.startsWith(prefix));
// The popularity readings among them, npm's and GitHub's.
const popularityAsks = (sent) => [
  ...sentTo(sent, VENDOR_NPM_DOWNLOADS_API),
  ...sentTo(sent, VENDOR_GITHUB_REPOS_API),
];
// The single-package OSV queries among them (the batch endpoint shares their prefix).
const osvQueries = (sent) => sent.filter((r) => r.url === VENDOR_OSV_API);
// A popular npm package's reading, well over the bar.
const POPULAR = { downloads: 250000 };

const store = (over = {}) => ({
  set: new Set(),
  results: [],
  entries: [],
  packages: [],
  unpinned: [],
  unlocked: [],
  githubDeps: [],
  unsupportedDeps: [],
  missing: [],
  unparsedVendor: false,
  vendorFile: null,
  vulnerabilities: [],
  devVulnerabilities: [],
  unaudited: [],
  unpopularDeps: [],
  blocked: [],
  lockPackages: [],
  treeVulnerabilities: [],
  treeDevVulnerabilities: [],
  popularity: new Map(),
  ...over,
});

const pinnedEntry = (path, sourceUrl) => ({
  path,
  sourceUrl,
  trusted: true,
  pinned: true,
});

// ---- missing-vendor-file ----
// A declaration naming a file the submission does not ship. The check only reads
// addon.vendor.missing (resolveVendor decides what is missing), so this pins the
// shape it reports: the MISSING PATH is the location a reviewer is sent to, and the
// VENDOR file's own name rides on {{item}} - the two are easy to swap, and swapping
// them points the reviewer at a file that exists instead of the one that does not.
test("missing-vendor-file: one warning per missing entry, listing the path", async () => {
  const ctx = {
    artifact: {
      files: new Map([["VENDORS.md", Buffer.from("file: lib/gone.js")]]),
      vendor: {
        missing: [
          {
            path: "lib/gone.js",
            sourceUrl: "https://unpkg.com/b@2.0.0/gone.js",
          },
        ],
      },
    },
  };
  const out = (await missingVendorFile.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "lib/gone.js");
  assert.equal(out[0].item, "VENDORS.md");
});

// Nothing declared missing is silence, not an empty finding.
test("missing-vendor-file: says nothing when every declared file is shipped", async () => {
  const ctx = { artifact: { files: new Map(), vendor: { missing: [] } } };
  assert.deepEqual(
    (await missingVendorFile.run(withManifest(ctx))).findings,
    []
  );
});

// ---- verifyScaDependencies (SCA mode dependency audit) ----
// A source review reads its dependencies from the lock alone: the store's lockPackages and
// lockGithubInstalls, never the package.json buckets.

/** A GitHub install as githubInstalls produces one. */
const ghLocked = (name, repo, direct = true) => ({
  name,
  version: "1.0.0",
  repo,
  direct,
  file: "package-lock.json",
  token: `node_modules/${name}`,
});

test("verifyScaDependencies: a non-popular declared dep is recorded at its lock entry", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({ lockPackages: [locked("niche", "1.0.0", false, true)] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: { batch: { "niche@1.0.0": {} } },
      popularity: { npm: { niche: { downloads: 30 } } },
    })
  );
  assert.deepEqual(addon.vendor.unpopularDeps, [
    {
      name: "niche",
      version: "1.0.0",
      file: "package-lock.json",
      token: "node_modules/niche",
    },
  ]);
});

test("verifyScaDependencies: a POPULAR declared dep is allowed (not recorded)", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({ lockPackages: [locked("react", "18.0.0", false, true)] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: { batch: { "react@18.0.0": {} } },
      popularity: { npm: { react: { downloads: 5000 } } },
    })
  );
  assert.deepEqual(addon.vendor.unpopularDeps, []);
});

// Popularity asks whether the developer chose a reputable library. A package the lock
// records nobody declaring was chosen by nobody, so the question does not arise.
test("verifyScaDependencies: a pulled-in package is not popularity-gated", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [locked("deep", "1.0.0")],
      lockGithubInstalls: [ghLocked("ghdeep", "u/ghdeep", false)],
    })
  );
  const { net, sent } = observed(
    seededNet({ osv: { batch: { "deep@1.0.0": {} } } })
  );
  await verifyScaDependencies(addon, net);
  assert.deepEqual(popularityAsks(sent), []);
  assert.deepEqual(addon.vendor.unpopularDeps, []);
});

// One reading per package, not per release: a lock may install two versions of one
// declared name.
test("verifyScaDependencies: a declared name is looked up once", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [
        locked("twice", "1.0.0", false, true),
        locked("twice", "2.0.0", true, true),
      ],
    })
  );
  const { net, sent } = observed(
    seededNet({
      osv: { batch: { "twice@1.0.0": {}, "twice@2.0.0": {} } },
      popularity: { npm: { twice: { downloads: 30 } } },
    })
  );
  await verifyScaDependencies(addon, net);
  assert.equal(popularityAsks(sent).length, 1);
  assert.equal(addon.vendor.unpopularDeps.length, 1);
});

test("verifyScaDependencies: lookups that find nothing (404) record nothing", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [locked("niche", "1.0.0", false, true)],
      lockGithubInstalls: [ghLocked("widget", "u/widget")],
    })
  );
  // Popularity and repositories answer "no such package" with a 404, kept as its offline
  // stand-in (null). OSV answers a package it has no record of with an empty 200.
  const nothingFound = seededNet({
    osv: { batch: { "niche@1.0.0": {} } },
    popularity: { npm: { niche: null }, github: { "u/widget": null } },
  });
  await verifyScaDependencies(addon, nothingFound);
  assert.deepEqual(addon.vendor.unpopularDeps, []);
});

// A declared package the lock installs from GitHub is gated by stars (the same bar as a
// VENDOR.md github source) - it is never audited by name, so this is what is asked of it.
test("verifyScaDependencies: a low-star GitHub install is recorded as unreviewable", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({ lockGithubInstalls: [ghLocked("widget", "u/widget")] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      popularity: { github: { "u/widget": { stargazers_count: 5 } } },
    })
  );
  assert.deepEqual(addon.vendor.unpopularDeps, [
    {
      name: "widget",
      version: "1.0.0",
      file: "package-lock.json",
      token: "node_modules/widget",
    },
  ]);
});

test("verifyScaDependencies: a popular (high-star) GitHub install is allowed", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({ lockGithubInstalls: [ghLocked("widget", "u/widget")] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      popularity: { github: { "u/widget": { stargazers_count: 5000 } } },
    })
  );
  assert.deepEqual(addon.vendor.unpopularDeps, []);
});

test("verifyScaDependencies: a trusted-org (thunderbird) GitHub install is a free pass", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockGithubInstalls: [ghLocked("helper", "thunderbird/helper")],
    })
  );
  // Nothing is answered, so a lookup would end the test: the trusted org never triggers one.
  await verifyScaDependencies(addon, seededNet());
  assert.deepEqual(addon.vendor.unpopularDeps, []);
});

// Every installed package goes through one batch, and each hit lands in one of four lists
// by the lock's own two markers. The two declared lists are what vendor-vulnerable and
// vendor-vulnerable-dev read, anchored at the lock entry like the indirect pair.
test("verifyScaDependencies: hits route by the lock's declared and dev markers", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [
        locked("build-tool", "1.0.0", true, true),
        locked("lib", "2.0.0", false, true),
        locked("pulled", "3.0.0"),
        locked("pulled-dev", "4.0.0", true),
      ],
    })
  );
  const hit = (id) => ({ vulns: [{ id }] });
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: {
          "build-tool@1.0.0": hit("A"),
          "lib@2.0.0": hit("B"),
          "pulled@3.0.0": hit("C"),
          "pulled-dev@4.0.0": hit("D"),
        },
        advisories: {
          A: advisory("A", "HIGH", "2.0.0", "build-tool"),
          B: advisory("B", "CRITICAL", "2.0.1", "lib"),
          C: advisory("C", "HIGH", "3.0.1", "pulled"),
          D: advisory("D", "HIGH", "4.0.1", "pulled-dev"),
        },
      },
      // A build tool is held to the same bar as a shipped one.
      popularity: {
        npm: { "build-tool": { downloads: 5 }, lib: { downloads: 5 } },
      },
    })
  );
  const names = (list) => list.map((v) => `${v.name}@${v.file}`);
  assert.deepEqual(names(addon.vendor.devVulnerabilities), [
    "build-tool@package-lock.json",
  ]);
  assert.deepEqual(names(addon.vendor.vulnerabilities), [
    "lib@package-lock.json",
  ]);
  assert.deepEqual(names(addon.vendor.treeVulnerabilities), [
    "pulled@package-lock.json",
  ]);
  assert.deepEqual(names(addon.vendor.treeDevVulnerabilities), [
    "pulled-dev@package-lock.json",
  ]);
  // And the obscure build tool is flagged, for the reason it is audited at all: the
  // reviewer installs and RUNS it.
  assert.deepEqual(
    addon.vendor.unpopularDeps.map((d) => d.name),
    ["build-tool", "lib"]
  );
});

// A declared dependency is held to the same band as the rest of the tree in a source
// review: a moderate advisory does not fail it, so it is not reported.
test("verifyScaDependencies: a declared package's moderate advisory is not recorded", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [
        locked("lib", "2.0.0", false, true),
        locked("tool", "1.0.0", true, true),
      ],
    })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: {
          "lib@2.0.0": { vulns: [{ id: "M" }] },
          "tool@1.0.0": { vulns: [{ id: "M" }] },
        },
        advisories: { M: advisory("M", "MODERATE", "9.9.9", "lib") },
      },
      popularity: {
        npm: { lib: { downloads: 99999 }, tool: { downloads: 99999 } },
      },
    })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, []);
  assert.deepEqual(addon.vendor.devVulnerabilities, []);
});

// The popular package foo@1.0.0 with no advisories, serving the sources given (URL -> body).
const fooNet = (bytes) =>
  seededNet({
    osv: { query: { "foo@1.0.0": {} } },
    popularity: { npm: { foo: POPULAR } },
    sources: { bytes },
  });
// foo@1.0.0 with no advisories, serving `sources` (as seededNet takes them), for an outcome
// that never asks npm about it: modified or unfetchable.
const fooUnread = (sources) =>
  seededNet({ osv: { query: { "foo@1.0.0": {} } }, sources });

test("verifyVendor: VENDOR entry that matches a popular pinned source -> verified", async () => {
  const url = "https://unpkg.com/foo@1.0.0/a.js";
  const addon = addonWith(
    { "a.js": "BODY\n" },
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  await verifyVendor(addon, fooNet({ [url]: "BODY\n" }));
  assert.deepEqual(addon.vendor.results, [
    { path: "a.js", source: url, outcome: "verified" },
  ]);
});

test("verifyVendor: an EOL-only difference still verifies", async () => {
  const url = "https://unpkg.com/foo@1.0.0/a.js";
  const addon = addonWith(
    { "a.js": "line1\r\nline2\r\n" }, // CRLF + trailing newline
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  await verifyVendor(addon, fooNet({ [url]: "line1\nline2" })); // LF, no trailing
  assert.equal(addon.vendor.results[0].outcome, "verified");
});

// An npm-registry tarball source is verified by extracting the whole package and
// matching the bundled file's content hash against any file inside (EOL-tolerant).
const TGZ_URL = "https://registry.npmjs.org/foo/-/foo-1.0.0.tgz";
const tgzEntry = () => ({
  set: new Set(["vendor/foo.js"]),
  entries: [pinnedEntry("vendor/foo.js", TGZ_URL)],
});

test("verifyVendor: a file matching an npm-registry tarball -> verified", async () => {
  const tgz = makeTgz({
    "package/dist/foo.js": "BODY\n",
    "package/package.json": "{}\n",
  });
  const addon = addonWith({ "vendor/foo.js": "BODY\n" }, store(tgzEntry()));
  await verifyVendor(addon, fooNet({ [TGZ_URL]: tgz }));
  assert.deepEqual(addon.vendor.results, [
    { path: "vendor/foo.js", source: TGZ_URL, outcome: "verified" },
  ]);
});

test("verifyVendor: an EOL-only diff against a tarball entry still verifies", async () => {
  const tgz = makeTgz({ "package/dist/foo.js": "a\r\nb\r\n" }); // CRLF upstream
  const addon = addonWith({ "vendor/foo.js": "a\nb" }, store(tgzEntry())); // LF
  await verifyVendor(addon, fooNet({ [TGZ_URL]: tgz }));
  assert.equal(addon.vendor.results[0].outcome, "verified");
});

test("verifyVendor: a tarball with no matching file -> modified", async () => {
  const tgz = makeTgz({ "package/dist/foo.js": "UPSTREAM\n" });
  const addon = addonWith(
    { "vendor/foo.js": "LOCALLY CHANGED\n" },
    store(tgzEntry())
  );
  await verifyVendor(addon, fooUnread({ bytes: { [TGZ_URL]: tgz } }));
  assert.equal(addon.vendor.results[0].outcome, "modified");
});

test("verifyVendor: an unfetchable tarball -> unfetchable", async () => {
  const addon = addonWith({ "vendor/foo.js": "BODY\n" }, store(tgzEntry()));
  await verifyVendor(addon, fooUnread({ missing: [TGZ_URL] }));
  assert.equal(addon.vendor.results[0].outcome, "unfetchable");
});

// A folder entry resolves its github tree -> repo ZIP and verifies EACH file under
// the directory against the archive's subpath: a file present upstream verifies, a
// file that is not is `modified` (-> a vendor-modified finding).
test("verifyVendor: a folder verifies each file against the repo archive subpath", async () => {
  const SHA = "0123456789012345678901234567890123456789";
  const TREE = `https://github.com/o/r/tree/${SHA}/modules/vfs`;
  const zip = new AdmZip();
  zip.addFile(`r-${SHA}/modules/vfs/a.js`, Buffer.from("AAA\n"));
  zip.addFile(`r-${SHA}/modules/vfs/sub/c.js`, Buffer.from("CCC\n"));
  zip.addFile(`r-${SHA}/other/d.js`, Buffer.from("DDD\n")); // outside the subpath
  const addon = addonWith(
    {
      "vendor/lib/a.js": "AAA\n", // matches upstream
      "vendor/lib/c.js": "CCC\n", // matches upstream (nested)
      "vendor/lib/b.js": "LOCAL ONLY\n", // not upstream -> modified
    },
    store({
      folders: new Set(["vendor/lib"]),
      entries: [
        {
          path: "vendor/lib",
          sourceUrl: TREE,
          trusted: true,
          pinned: true,
          kind: "folder",
        },
      ],
    })
  );
  await verifyVendor(
    addon,
    seededNet({
      popularity: { github: { "o/r": { stargazers_count: 5000 } } },
      sources: {
        bytes: {
          [`https://github.com/o/r/archive/${SHA}.zip`]: zip.toBuffer(),
        },
      },
    })
  );
  const byPath = Object.fromEntries(
    addon.vendor.results.map((r) => [r.path, r.outcome])
  );
  assert.equal(addon.vendor.results.length, 3); // one per file under the folder
  assert.notEqual(byPath["vendor/lib/a.js"], "modified");
  assert.notEqual(byPath["vendor/lib/c.js"], "modified");
  assert.equal(byPath["vendor/lib/b.js"], "modified");
  // the modified file becomes a vendor-modified finding
  assert.ok(
    (await vendorModified.run(withManifest({ artifact: addon }))).findings.some(
      (f) => f.file === "vendor/lib/b.js"
    )
  );
});

test("verifyVendor: a real byte difference is modified, a niche lib not-popular", async () => {
  const url = "https://unpkg.com/foo@1.0.0/a.js";
  const modified = addonWith(
    { "a.js": "MINE" },
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  await verifyVendor(modified, fooUnread({ bytes: { [url]: "UPSTREAM" } }));
  assert.equal(modified.vendor.results[0].outcome, "modified");

  const niche = addonWith(
    { "a.js": "BODY" },
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  // A readable not-popular VENDOR file was skipped as vendored - prove it leaves
  // the non-authored set so the source-level checks scan it as authored code.
  niche.bundled.nonAuthored.add("a.js");
  await verifyVendor(
    niche,
    seededNet({
      osv: { query: { "foo@1.0.0": {} } },
      popularity: { npm: { foo: { downloads: 3 } } },
      sources: { bytes: { [url]: "BODY" } },
    })
  );
  applyUnverifiedVendor(niche); // the pipeline's post-classifyBundled reconciliation
  // not-popular is not a manual-review result. It is dropped from results and
  // recorded as an untrusted (here readable) library, reviewed as authored code.
  assert.deepEqual(niche.vendor.results, []);
  assert.equal(niche.bundled.untrusted.length, 1);
  assert.equal(niche.bundled.untrusted[0].file, "a.js");
  assert.equal(niche.bundled.untrusted[0].unreadable, false);
  assert.equal(niche.bundled.nonAuthored.has("a.js"), false); // scanned as authored
});

test("verifyVendor: an unfetchable source -> unfetchable", async () => {
  const url = "https://unpkg.com/foo@1.0.0/a.js";
  const addon = addonWith(
    { "a.js": "BODY" },
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  await verifyVendor(addon, fooUnread({ missing: [url] }));
  assert.equal(addon.vendor.results[0].outcome, "unfetchable");
});

// A short-form GitHub ref is settled by asking GitHub whether it is a tag: a tag of any
// name is pinned and verified, a ref GitHub lists no tag for is unpinned, and a host that
// gives no answer leaves the answer by shape standing.
test("verifyVendor: GitHub settles a short ref as tag or branch", async () => {
  const run = async (ref, tags) => {
    const url = `https://raw.githubusercontent.com/someone/repo/${ref}/lib.js`;
    const addon = addonWith(
      { "lib.js": "BODY\n" },
      store({
        set: new Set(["lib.js"]),
        entries: [
          {
            ...pinnedEntry("lib.js", url),
            pinned: classifySource(url).pinned,
          },
        ],
        results: classifySource(url).pinned
          ? []
          : [{ path: "lib.js", source: url, outcome: "unpinned-source" }],
      })
    );
    const github = { "someone/repo": { stargazers_count: 5000 } };
    if (tags) {
      github[`someone/repo/git/matching-refs/tags/${ref}`] = tags;
    }
    await verifyVendor(
      addon,
      seededNet({
        popularity: { github },
        sources: {
          bytes: { [url]: "BODY\n" },
          missing: [`https://unpkg.com/repo@${ref}/?meta`],
        },
      })
    );
    return addon.vendor.results.map((r) => r.outcome);
  };
  // A prefixed tag, unpinned by its shape, is a tag: verified, its unpinned row gone.
  assert.deepEqual(
    await run("jquery-3.6.0", [{ ref: "refs/tags/jquery-3.6.0" }]),
    ["verified"]
  );
  // A version-shaped branch, pinned by its shape, is no tag: reported unpinned.
  assert.deepEqual(await run("v3.0", []), ["unpinned-source"]);
  // A matching-refs list holding only a longer tag does not name this one.
  assert.deepEqual(await run("v3.0", [{ ref: "refs/tags/v3.0.1" }]), [
    "unpinned-source",
  ]);
});

// GitHub refusing the tag lookup (a rate limit) leaves the answer by shape standing, and
// the review goes on: a version-shaped ref is verified, a branch-like one stays unpinned.
test("verifyVendor: a refused tag lookup keeps the answer by shape", async () => {
  const run = async (ref) => {
    const url = `https://raw.githubusercontent.com/someone/repo/${ref}/lib.js`;
    const pinned = classifySource(url).pinned;
    const addon = addonWith(
      { "lib.js": "BODY\n" },
      store({
        set: new Set(["lib.js"]),
        entries: [{ ...pinnedEntry("lib.js", url), pinned }],
        results: pinned
          ? []
          : [{ path: "lib.js", source: url, outcome: "unpinned-source" }],
      })
    );
    const version = ref.startsWith("v") ? ref.slice(1) : ref;
    await verifyVendor(
      addon,
      seededNet({
        popularity: {
          github: {
            "someone/repo": { stargazers_count: 5000 },
            [`someone/repo/git/matching-refs/tags/${ref}`]: seeded({
              status: 503,
            }),
          },
        },
        sources: {
          bytes: { [url]: "BODY\n" },
          missing: [`https://unpkg.com/repo@${version}/?meta`],
        },
      })
    );
    return addon.vendor.results.map((r) => r.outcome);
  };
  assert.deepEqual(await run("v1.0.0"), ["verified"]);
  assert.deepEqual(await run("main"), ["unpinned-source"]);
});

test("classifySource accepts a github.com release asset, keeping the declared URL", async () => {
  const url =
    "https://github.com/kewisch/ical.js/releases/download/v2.2.1/ical.min.js";
  const gh = classifySource(url);
  assert.deepEqual(
    [gh.trusted, gh.pinned, gh.kind, gh.repo, gh.ref, gh.rawUrl],
    [true, true, "github", "kewisch/ical.js", "v2.2.1", url]
  );
  // Only <tag>/<file> is a release asset: not a bare releases page, a tag alone, or a
  // nested path. Its ref is a tag by the URL's own form, so it is pinned whatever its
  // name, "latest" included.
  for (const bad of [
    "https://github.com/kewisch/ical.js/releases",
    "https://github.com/kewisch/ical.js/releases/download/v2.2.1",
    "https://github.com/kewisch/ical.js/releases/download/v2.2.1/dist/ical.min.js",
  ]) {
    assert.equal(classifySource(bad).trusted, false, bad);
  }
  assert.equal(
    classifySource(
      "https://github.com/kewisch/ical.js/releases/download/latest/ical.min.js"
    ).pinned,
    true
  );
});

test("verifyVendor: a github release asset is byte-compared and star-gated", async () => {
  const url =
    "https://github.com/someone/repo/releases/download/v1.0.0/lib.min.js";
  const mk = () =>
    addonWith(
      { "vendor/lib.min.js": "BODY\n" },
      store({
        set: new Set(["vendor/lib.min.js"]),
        entries: [pinnedEntry("vendor/lib.min.js", url)],
      })
    );
  const starred = (stargazers_count) =>
    seededNet({
      popularity: { github: { "someone/repo": { stargazers_count } } },
      // No npm release of the repo's name answers for it.
      sources: {
        bytes: { [url]: "BODY\n" },
        missing: ["https://unpkg.com/repo@1.0.0/?meta"],
      },
    });

  const popular = mk();
  await verifyVendor(popular, starred(1180));
  assert.equal(popular.vendor.results[0].outcome, "verified");

  const niche = mk();
  await verifyVendor(niche, starred(5)); // below VENDOR_GITHUB_MIN_STARS
  applyUnverifiedVendor(niche);
  assert.deepEqual(niche.vendor.results, []);
  assert.equal(niche.bundled.untrusted[0].file, "vendor/lib.min.js");
});

test("verifyVendor: a github source from a trusted org verifies despite low stars, no popularity lookup", async () => {
  const url =
    "https://github.com/thunderbird/webext-support/blob/" +
    "6bbbf8ac2105d04c1b59083e8bd52e0046448ec7/modules/i18n/i18n.mjs";
  const addon = addonWith(
    { "vendor/i18n.mjs": "BODY\n" },
    store({
      set: new Set(["vendor/i18n.mjs"]),
      entries: [pinnedEntry("vendor/i18n.mjs", url)],
    })
  );
  // The raw bytes match, and no reading is seeded, so a stars lookup would end the test
  // (a trusted org is accepted by provenance).
  const raw =
    "https://raw.githubusercontent.com/thunderbird/webext-support/" +
    "6bbbf8ac2105d04c1b59083e8bd52e0046448ec7/modules/i18n/i18n.mjs";
  await verifyVendor(
    addon,
    seededNet({ sources: { bytes: { [raw]: "BODY\n" } } })
  );
  assert.equal(addon.vendor.results[0].outcome, "verified");
});

test("verifyVendor: a github source from a non-trusted org is still star-gated", async () => {
  const url =
    "https://github.com/someone/repo/blob/" +
    "6bbbf8ac2105d04c1b59083e8bd52e0046448ec7/lib.js";
  const addon = addonWith(
    { "vendor/lib.js": "BODY\n" },
    store({
      set: new Set(["vendor/lib.js"]),
      entries: [pinnedEntry("vendor/lib.js", url)],
    })
  );
  const raw =
    "https://raw.githubusercontent.com/someone/repo/" +
    "6bbbf8ac2105d04c1b59083e8bd52e0046448ec7/lib.js";
  await verifyVendor(
    addon,
    seededNet({
      // below VENDOR_GITHUB_MIN_STARS
      popularity: { github: { "someone/repo": { stargazers_count: 5 } } },
      sources: {
        bytes: { [raw]: "BODY\n" },
        // No npm release of the repo's name answers for it.
        missing: [
          "https://unpkg.com/repo@6bbbf8ac2105d04c1b59083e8bd52e0046448ec7/?meta",
        ],
      },
    })
  );
  applyUnverifiedVendor(addon);
  // star-gated -> not-popular -> untrusted (authored code), dropped from results.
  assert.deepEqual(addon.vendor.results, []);
  assert.equal(addon.bundled.untrusted[0].file, "vendor/lib.js");
});

// The unpkg listing of jszip@3.10.1, the release the listing tests declare.
const JSZIP_META = "https://unpkg.com/jszip@3.10.1/?meta";

// A network serving one unpkg listing, and whatever else `answers` seeds. No source bytes
// are seeded, so a download would end the test.
const listed = (url, listing, answers = {}) =>
  seededNet({ ...answers, sources: { meta: { [url]: listing } } });

test("verifyVendor: a file that does not hash-match any published file is not claimed", async () => {
  const sri = `sha256-${createHash("sha256").update("UPSTREAM").digest("base64")}`;
  const addon = addonWith(
    { "lib/jszip.min.js": "MY OWN CODE" }, // same basename, different bytes
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const listing = { files: [{ path: "/dist/jszip.min.js", integrity: sri }] };
  await verifyVendor(addon, listed(JSZIP_META, listing));
  assert.deepEqual(addon.vendor.results, []);
  assert.equal(addon.vendor.set.has("lib/jszip.min.js"), false);
});

test("verifyVendor: a renamed verbatim copy is matched by hash (basename-independent)", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/renamed.js": body }, // a different name than the published file
    store({ packages: [{ name: "pkg", version: "2.0.0" }] })
  );
  const listing = { files: [{ path: "/dist/foo.js", integrity: sri }] };
  const base = "https://unpkg.com/pkg@2.0.0";
  await verifyVendor(
    addon,
    listed(`${base}/?meta`, listing, {
      osv: { query: { "pkg@2.0.0": {} } },
      popularity: { npm: { pkg: POPULAR } },
    })
  );
  assert.deepEqual(addon.vendor.results, [
    {
      path: "vendor/renamed.js",
      source: `${base}/dist/foo.js`,
      outcome: "verified",
    },
  ]);
});

test("verifyVendor: a hash match for a niche package is not-popular", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lib.js": body },
    store({ packages: [{ name: "niche", version: "1.0.0" }] })
  );
  const listing = { files: [{ path: "/lib.js", integrity: sri }] };
  await verifyVendor(
    addon,
    listed("https://unpkg.com/niche@1.0.0/?meta", listing, {
      osv: { query: { "niche@1.0.0": {} } },
      popularity: { npm: { niche: { downloads: 3 } } },
    })
  );
  applyUnverifiedVendor(addon);
  // niche npm dep -> not-popular -> untrusted (authored code), dropped from results.
  assert.deepEqual(addon.vendor.results, []);
  assert.equal(addon.bundled.untrusted[0].file, "vendor/lib.js");
});

// unpkg's real "?meta" is a FLAT files array whose entries carry the MIME type in
// `type` (not the literal "file") plus a per-file sha256 `integrity`. A packaged
// file is matched by hashing it locally and comparing to that integrity - no
// bytes are fetched (none are seeded, so a download would end the test). Matching on a literal type === "file"
// would extract nothing from this listing and leave every vendored copy unrecognized.
// Downloading each file instead of hashing locally would hang on a big package.
test("verifyVendor: a flat ?meta file is matched by sha256 integrity, no download", async () => {
  const body = "WA\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/webawesome/webawesome.js": body },
    store({ packages: [{ name: "@awesome.me/webawesome", version: "3.3.1" }] })
  );
  const listing = {
    package: "@awesome.me/webawesome",
    version: "3.3.1",
    prefix: "/",
    files: [
      {
        path: "/dist/webawesome.js",
        type: "application/javascript",
        integrity: sri,
      },
      {
        path: "/dist-cdn/webawesome.js",
        type: "application/javascript",
        integrity: sri,
      },
    ],
  };
  const base = "https://unpkg.com/@awesome.me/webawesome@3.3.1";
  await verifyVendor(
    addon,
    listed(`${base}/?meta`, listing, {
      osv: { query: { "@awesome.me/webawesome@3.3.1": {} } },
      popularity: { npm: { "@awesome.me/webawesome": POPULAR } },
    })
  );
  assert.ok(addon.vendor.set.has("vendor/webawesome/webawesome.js"));
  assert.deepEqual(addon.vendor.results, [
    {
      path: "vendor/webawesome/webawesome.js",
      source: `${base}/dist/webawesome.js`,
      outcome: "verified",
    },
  ]);
});

// ---- whether the add-on is carrying the release it declares ----
// The shipped XPI carries its libraries as-is, so the hash match against the published
// release answers whether a package.json dependency describes this artifact at all -
// and the OSV audit and the policy blocklist, whose findings both say the add-on ships
// the library and both end the review, are made only where it does. The three answers
// the question can have are pinned here, since a golden can only show two of them.

const ADVISORY = {
  vulns: [{ id: "GHSA-x", database_specific: { severity: "HIGH" } }],
};
// jszip@3.10.1 as OSV and npm answer for it: advised against, and popular.
const JSZIP_ADVISED = {
  osv: { query: { "jszip@3.10.1": ADVISORY } },
  popularity: { npm: { jszip: POPULAR } },
};

test("verifyVendor: a declared dependency no packaged file came from is not audited", async () => {
  const sri = `sha256-${createHash("sha256").update("UPSTREAM").digest("base64")}`;
  const addon = addonWith(
    { "bg.js": "MY OWN CODE" },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const listing = { files: [{ path: "/dist/jszip.js", integrity: sri }] };
  const { net, sent } = observed(listed(JSZIP_META, listing));
  await verifyVendor(addon, net);
  // Not merely unreported - never asked. The request itself is the cost.
  assert.deepEqual(osvQueries(sent), []);
  assert.deepEqual(addon.vendor.vulnerabilities, []);
});

test("verifyVendor: a declared dependency the add-on ships is audited", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lib.js": body },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const listing = { files: [{ path: "/dist/jszip.js", integrity: sri }] };
  const { net, sent } = observed(listed(JSZIP_META, listing, JSZIP_ADVISED));
  await verifyVendor(addon, net);
  assert.equal(osvQueries(sent).length, 1);
  assert.equal(addon.vendor.vulnerabilities[0].name, "jszip");
});

// OSV answers every query with an object, `{}` where it has nothing to say, so a reply
// that is not one is no answer, never a clean package.
test("verifyVendor: an OSV reply that is not an object is no answer", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lib.js": body },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const listing = { files: [{ path: "/dist/jszip.js", integrity: sri }] };
  // OSV replies with a JSON string.
  const notAnObject = listed(JSZIP_META, listing, {
    osv: {
      query: { "jszip@3.10.1": seeded({ status: 200, json: "not json" }) },
    },
    popularity: { npm: { jszip: POPULAR } },
  });
  await assert.rejects(
    verifyVendor(addon, notAnObject),
    (err) => err instanceof NoAnswerError && /not an object/.test(err.message)
  );
});

test("verifyVendor: a copy differing only in line endings is the release it declares", async () => {
  // The published listing offers a hash of the release's exact bytes, so the packaged
  // file is offered back in each rendering it could have been published in. A CRLF
  // checkout of an LF release is the ordinary case, and is the same library.
  const published = "LIB\nLINE2\n";
  const sri = `sha256-${createHash("sha256").update(published).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lib.js": "LIB\r\nLINE2\r\n" },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const listing = { files: [{ path: "/dist/jszip.js", integrity: sri }] };
  const { net, sent } = observed(listed(JSZIP_META, listing, JSZIP_ADVISED));
  await verifyVendor(addon, net);
  assert.equal(osvQueries(sent).length, 1);
  assert.equal(addon.vendor.vulnerabilities[0].name, "jszip");
  assert.ok(addon.vendor.set.has("vendor/lib.js"));
});

test("verifyVendor: a release unpkg does not have is not audited either", async () => {
  const addon = addonWith(
    { "vendor/lib.js": "LIB\n" },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const { net, sent } = observed(
    seededNet({ sources: { missing: [JSZIP_META] } })
  );
  await verifyVendor(addon, net);
  // A 404 says the release was never published, so nothing packaged can have come from
  // it.
  assert.deepEqual(osvQueries(sent), []);
  assert.deepEqual(addon.vendor.vulnerabilities, []);
  assert.deepEqual(addon.vendor.packages, []);
});

// A listing that got no answer decides nothing: reading it as "not carried" would drop the
// declaration before its audit, and a vulnerable library would pass. The review stops.
test("verifyVendor: a listing that gets no answer ends the review", async () => {
  const addon = addonWith(
    { "vendor/lib.js": "LIB\n" },
    store({ packages: [{ name: "jszip", version: "3.10.1" }] })
  );
  const silentListing = seededNet({
    sources: { meta: { [JSZIP_META]: seeded({ status: 503 }) } },
  });
  await assert.rejects(verifyVendor(addon, silentListing), NoAnswerError);
});

test("verifyVendor: a shipped file another declaration covers still answers for the release", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lib.js": body },
    // A VENDOR entry already exempts the file, which is what resolveVendor records
    // offline. The file is still the release's, so the dependency is still audited -
    // and is still recorded only once.
    store({
      set: new Set(["vendor/lib.js"]),
      packages: [{ name: "jszip", version: "3.10.1" }],
    })
  );
  const listing = { files: [{ path: "/dist/jszip.js", integrity: sri }] };
  const { net, sent } = observed(listed(JSZIP_META, listing, JSZIP_ADVISED));
  await verifyVendor(addon, net);
  assert.equal(osvQueries(sent).length, 1);
  assert.equal(addon.vendor.vulnerabilities[0].name, "jszip");
  assert.deepEqual(addon.vendor.results, []);
});

// ---- OSV vulnerability audit ----

// A package OSV reports an advisory for is recorded on vendor.vulnerabilities,
// aggregated per package: a CVE alias is preferred over the OSV id, the severity
// is the database-specific label, and the fixed versions come from the matching
// npm `affected` ranges. The add-on ships the library, which is what puts the
// dependency in front of the audit at all.
test("verifyVendor: the OSV audit records a vulnerable pinned package", async () => {
  const body = "LODASH\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    { "vendor/lodash.js": body },
    store({ packages: [{ name: "lodash", version: "4.17.20" }] })
  );
  const osv = {
    vulns: [
      {
        id: "GHSA-35jh-r3h4-6jhm",
        aliases: ["CVE-2021-23337"],
        database_specific: { severity: "HIGH" },
        affected: [
          {
            package: { ecosystem: "npm", name: "lodash" },
            ranges: [
              {
                type: "SEMVER",
                events: [{ introduced: "0" }, { fixed: "4.17.21" }],
              },
            ],
          },
        ],
      },
    ],
  };
  const listing = { files: [{ path: "/lodash.js", integrity: sri }] };
  await verifyVendor(
    addon,
    listed("https://unpkg.com/lodash@4.17.20/?meta", listing, {
      osv: { query: { "lodash@4.17.20": osv } },
      popularity: { npm: { lodash: POPULAR } },
    })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [
    {
      name: "lodash",
      version: "4.17.20",
      ids: ["CVE-2021-23337"],
      severity: "high",
      fixed: ["4.17.21"],
      file: "package.json", // a package.json dep anchors there, by its name
      token: "lodash",
    },
  ]);
});

// auditIdentifiedLibraries OSV-audits the libraries the hash classifier recognized
// (bundled.classified entries with a libraryId), so an UNDECLARED vulnerable bundle
// is recorded just like a declared dep. The dispensary name is mapped to its npm
// package (angularjs -> angular) and the vuln anchors at the bundled file with an
// empty token (no declaration line). A classified entry without a libraryId is not
// a library and is skipped.
test("auditIdentifiedLibraries: an undeclared identified library is OSV-audited", async () => {
  const addon = addonWith({ "vendor/lib.min.js": "LIBBYTES" }, store());
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "vendor/lib.min.js",
        library: true,
        libraryId: { name: "angularjs", version: "1.0.2" },
      },
      { file: "app.js", library: false }, // not a library -> skipped
    ],
  };
  const osv = {
    vulns: [
      {
        id: "GHSA-aaaa-bbbb-cccc",
        aliases: ["CVE-2024-9999"],
        database_specific: { severity: "CRITICAL" },
        affected: [
          {
            package: { ecosystem: "npm", name: "angular" },
            ranges: [
              {
                type: "SEMVER",
                events: [{ introduced: "0" }, { fixed: "1.8.0" }],
              },
            ],
          },
        ],
      },
    ],
  };
  await auditIdentifiedLibraries(
    addon,
    seededNet({ osv: { query: { "angular@1.0.2": osv } } })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [
    {
      name: "angular", // dispensary "angularjs" mapped to its npm package
      version: "1.0.2",
      ids: ["CVE-2024-9999"],
      severity: "critical",
      fixed: ["1.8.0"],
      file: "vendor/lib.min.js", // anchors at the bundled file
      token: "", // no declaration line for an undeclared library
    },
  ]);
});

// A WebAssembly module identified as a release is a library like any other: its release is
// audited, anchored at the module file.
test("auditIdentifiedLibraries: an identified WebAssembly module is OSV-audited", async () => {
  const addon = addonWith({ "lib/sql-wasm.wasm": "\0asm" }, store());
  addon.bundled = {
    classified: [],
    wasm: [
      {
        file: "lib/sql-wasm.wasm",
        library: true,
        libraryId: { name: "sql.js", version: "1.0.0" },
      },
      { file: "own.wasm", library: false }, // no release -> skipped
    ],
  };
  const osv = {
    vulns: [
      {
        id: "GHSA-wasm-wasm-wasm",
        aliases: ["CVE-2024-1111"],
        database_specific: { severity: "HIGH" },
        affected: [
          {
            package: { ecosystem: "npm", name: "sql.js" },
            ranges: [
              {
                type: "SEMVER",
                events: [{ introduced: "0" }, { fixed: "1.2.0" }],
              },
            ],
          },
        ],
      },
    ],
  };
  await auditIdentifiedLibraries(
    addon,
    seededNet({ osv: { query: { "sql.js@1.0.0": osv } } })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [
    {
      name: "sql.js",
      version: "1.0.0",
      ids: ["CVE-2024-1111"],
      severity: "high",
      fixed: ["1.2.0"],
      file: "lib/sql-wasm.wasm",
      token: "",
    },
  ]);
});

// Each release is audited at most once: the same library bundled in two files, or
// one already flagged by verifyVendor as a declared dep / VENDOR entry, is neither
// re-queried (a counted postJson) nor double-reported.
test("auditIdentifiedLibraries: dedupes by release across files and prior audits", async () => {
  const addon = addonWith(
    { "a/jquery.min.js": "A", "b/jquery.min.js": "B", "c/moment.min.js": "C" },
    store({
      // moment 2.0.0 was already recorded as a declared dependency.
      vulnerabilities: [
        {
          name: "moment",
          version: "2.0.0",
          ids: ["CVE-2017-0001"],
          severity: "high",
          fixed: [],
          file: "package.json",
          token: "moment",
        },
      ],
    })
  );
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "a/jquery.min.js",
        libraryId: { name: "jquery", version: "1.7.2" },
      },
      {
        file: "b/jquery.min.js",
        libraryId: { name: "jquery", version: "1.7.2" },
      },
      {
        file: "c/moment.min.js",
        libraryId: { name: "moment", version: "2.0.0" },
      },
    ],
  };
  const { net, sent } = observed(
    seededNet({
      osv: {
        query: {
          "jquery@1.7.2": {
            vulns: [
              {
                id: "CVE-2020-11022",
                database_specific: { severity: "MEDIUM" },
              },
            ],
          },
        },
      },
    })
  );
  await auditIdentifiedLibraries(addon, net);
  // jquery queried once (not twice), moment skipped (already recorded).
  assert.equal(osvQueries(sent).length, 1);
  assert.deepEqual(
    addon.vendor.vulnerabilities.map((v) => `${v.name}@${v.version}`),
    ["moment@2.0.0", "jquery@1.7.2"] // the prior moment entry + one jquery entry
  );
});

// A 404 from OSV is no answer: it says nothing about the library, so it ends the run rather
// than reading as one with no advisories.
test("auditIdentifiedLibraries: an OSV 404 ends the run", async () => {
  const addon = addonWith({ "vendor/lib.min.js": "X" }, store());
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "vendor/lib.min.js",
        library: true,
        libraryId: { name: "jquery", version: "1.7.2" },
      },
    ],
  };
  const osvDown = seededNet({
    osv: { query: { "jquery@1.7.2": seeded({ status: 404 }) } },
  });
  await assert.rejects(
    auditIdentifiedLibraries(addon, osvDown),
    (err) =>
      err instanceof NoAnswerError &&
      /api\.osv\.dev\/v1\/query \(HTTP 404\)/.test(err.message)
  );
  assert.deepEqual(addon.vendor.vulnerabilities, []);
});

// ---- the Mozilla policy blocklist short-circuit (auditNpm consults the `blocks` policy) ----

// The bodies of the OSV batches a review sent (observed), in order.
const batches = (sent) => sentTo(sent, VENDOR_OSV_BATCH_API).map((r) => r.body);

const JQUERY_BLOCK = parseLibraryBlocks(
  `- name: jquery\n  banned_below: "3.0.0"\n  reason: "old jquery"`
);

// A banned identified library is recorded on vendor.blocked and SKIPS the OSV query
// (auditNpm returns before postJson), so a disallowed library costs no OSV request.
// The policy is passed to the audit (a parameter, like the hash DB) - not on the store.
test("blocklist: a banned identified library is recorded and skips the OSV query", async () => {
  const addon = addonWith({ "vendor/jquery.min.js": "X" }, store());
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "vendor/jquery.min.js",
        library: true,
        libraryId: { name: "jquery", version: "1.7.2" },
      },
    ],
  };
  const { net, sent } = observed(seededNet());
  await auditIdentifiedLibraries(addon, net, JQUERY_BLOCK);
  assert.equal(osvQueries(sent).length, 0); // OSV never queried for a banned library
  assert.deepEqual(addon.vendor.blocked, [
    {
      name: "jquery",
      version: "1.7.2",
      status: "banned",
      reason: "old jquery",
      file: "vendor/jquery.min.js",
      token: "",
    },
  ]);
  assert.deepEqual(addon.vendor.vulnerabilities, []);
});

// An unadvised library is still ALLOWED, so it is recorded but still OSV-audited: a
// live CVE on an old-but-permitted library must still surface.
test("blocklist: an unadvised identified library is recorded but still OSV-audited", async () => {
  const blocks = parseLibraryBlocks(
    `- name: dompurify\n  unadvised_below: "2.4.0"\n  reason: "old dompurify"`
  );
  const addon = addonWith({ "vendor/dompurify.js": "X" }, store());
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "vendor/dompurify.js",
        library: true,
        libraryId: { name: "dompurify", version: "2.0.0" },
      },
    ],
  };
  const { net, sent } = observed(
    seededNet({ osv: { query: { "dompurify@2.0.0": {} } } })
  );
  await auditIdentifiedLibraries(addon, net, blocks);
  assert.equal(osvQueries(sent).length, 1); // unadvised is still audited
  assert.equal(addon.vendor.blocked.length, 1);
  assert.equal(addon.vendor.blocked[0].status, "unadvised");
});

// A banned library that is BOTH a declared dep (already on vendor.blocked from
// verifyVendor) AND hash-identified must NOT be recorded twice -
// auditIdentifiedLibraries seeds its `seen` dedup from vendor.blocked as well as
// vendor.vulnerabilities.
test("blocklist: a declared-AND-bundled banned library is recorded once, not twice", async () => {
  const addon = addonWith({ "vendor/jquery.min.js": "X" }, store());
  addon.vendor.blocked.push({
    name: "jquery",
    version: "1.7.2",
    status: "banned",
    reason: "old jquery",
    file: "package.json",
    token: "jquery",
  });
  addon.bundled = {
    wasm: [],
    classified: [
      {
        file: "vendor/jquery.min.js",
        libraryId: { name: "jquery", version: "1.7.2" },
      },
    ],
  };
  const { net, sent } = observed(seededNet());
  await auditIdentifiedLibraries(addon, net, JQUERY_BLOCK);
  assert.equal(osvQueries(sent).length, 0); // banned -> no OSV
  assert.equal(addon.vendor.blocked.length, 1); // not double-recorded
});

// In a source review every package the lock installs is matched against the policy,
// declared or not, shipped or build-only: vendor.blocked covers the whole installed tree.
// A banned release leaves the OSV batch, as auditNpm skips one, so it is reported once.
test("blocklist: a banned package anywhere in the lock is recorded and leaves the batch", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [
        locked("jquery", "1.7.2", true), // pulled in, build-only
        locked("other", "1.0.0"),
      ],
    })
  );
  const { net, sent } = observed(
    seededNet({ osv: { batch: { "other@1.0.0": { vulns: [] } } } })
  );
  await verifyScaDependencies(addon, net, JQUERY_BLOCK);
  assert.deepEqual(
    addon.vendor.blocked.map((b) => [b.name, b.status, b.file, b.token]),
    [["jquery", "banned", "package-lock.json", "node_modules/jquery"]]
  );
  assert.deepEqual(
    batches(sent)[0].queries.map((q) => q.package.name),
    ["other"]
  );
});

// An npm-sourced VENDOR entry is audited the same way as a package.json dep, but
// the vuln anchors at the VENDOR file by its source URL (not a quoted dep name).
test("verifyVendor: the OSV audit records a vulnerable npm VENDOR library", async () => {
  const url = "https://unpkg.com/lodash@4.17.20/lodash.js";
  const addon = addonWith(
    { "VENDOR.md": `lib/lodash.js\n${url}\n`, "lib/lodash.js": "BODY\n" },
    store({
      vendorFile: "VENDOR.md",
      set: new Set(["lib/lodash.js"]),
      entries: [
        { path: "lib/lodash.js", sourceUrl: url, trusted: true, pinned: true },
      ],
    })
  );
  const osv = {
    vulns: [
      {
        id: "GHSA-35jh-r3h4-6jhm",
        aliases: ["CVE-2021-23337"],
        database_specific: { severity: "HIGH" },
        affected: [
          {
            package: { ecosystem: "npm", name: "lodash" },
            ranges: [
              {
                type: "SEMVER",
                events: [{ introduced: "0" }, { fixed: "4.17.21" }],
              },
            ],
          },
        ],
      },
    ],
  };
  await verifyVendor(
    addon,
    seededNet({
      osv: { query: { "lodash@4.17.20": osv } },
      popularity: { npm: { lodash: POPULAR } },
      sources: { bytes: { [url]: "BODY\n" } },
    })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [
    {
      name: "lodash",
      version: "4.17.20",
      ids: ["CVE-2021-23337"],
      severity: "high",
      fixed: ["4.17.21"],
      file: "VENDOR.md",
      token: url,
    },
  ]);
});

test("verifyVendor: a clean package records no vulnerability", async () => {
  const addon = addonWith(
    {},
    store({ packages: [{ name: "left-pad", version: "1.3.0" }] })
  );
  await verifyVendor(
    addon,
    listed("https://unpkg.com/left-pad@1.3.0/?meta", { files: [] })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, []);
});

// ---- github -> npm resolution + audit (auditGithub) ----

// The SRI a ?meta listing carries for a body the bundled file should match.
const sriOf = (body) =>
  `sha256-${createHash("sha256").update(body).digest("base64")}`;

// An OSV response with one advisory affecting `name`, fixed in `fixed`.
const osvFor = (name, fixed) => ({
  vulns: [
    {
      id: "GHSA-xxxx-yyyy-zzzz",
      aliases: ["CVE-2022-24785"],
      database_specific: { severity: "HIGH" },
      affected: [
        {
          package: { ecosystem: "npm", name },
          ranges: [
            { type: "SEMVER", events: [{ introduced: "0" }, { fixed }] },
          ],
        },
      ],
    },
  ],
});

test("auditGithub: a github source whose npm twin matches by hash is OSV-audited", async () => {
  const url =
    "https://raw.githubusercontent.com/moment/moment/2.29.1/min/moment.min.js";
  const body = "MOMENT\n";
  const addon = addonWith(
    { "VENDOR.md": `lib/moment.min.js\n${url}\n`, "lib/moment.min.js": body },
    store({
      vendorFile: "VENDOR.md",
      set: new Set(["lib/moment.min.js"]),
      entries: [pinnedEntry("lib/moment.min.js", url)],
    })
  );
  // The deterministic candidate (repo name "moment" @ "2.29.1") serves a listing
  // whose SRI matches the bundled bytes, so the npm identity is proven.
  const listing = {
    files: [{ path: "/min/moment.min.js", integrity: sriOf(body) }],
  };
  await verifyVendor(
    addon,
    seededNet({
      osv: { query: { "moment@2.29.1": osvFor("moment", "2.29.2") } },
      popularity: {
        github: {
          "moment/moment": { stargazers_count: 5000 },
          // The short-form ref is a tag, which GitHub is asked to confirm.
          "moment/moment/git/matching-refs/tags/2.29.1": [
            { ref: "refs/tags/2.29.1" },
          ],
        },
      },
      sources: {
        bytes: { [url]: body },
        meta: { "https://unpkg.com/moment@2.29.1/?meta": listing },
      },
    })
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [
    {
      name: "moment",
      version: "2.29.1",
      ids: ["CVE-2022-24785"],
      severity: "high",
      fixed: ["2.29.2"],
      file: "VENDOR.md", // anchored at the declared github URL, not the npm one
      token: url,
    },
  ]);
  assert.deepEqual(addon.vendor.unaudited, []);
});

// ---- the vendor checks (pure readers of addon.vendor) ----

test("vendor-vulnerable: a recorded vulnerability becomes a finding at the package.json line", async () => {
  const pkg = '{\n  "dependencies": {\n    "lodash": "4.17.20"\n  }\n}';
  const ctx = {
    artifact: {
      files: new Map([["package.json", Buffer.from(pkg)]]),
      vendor: store({
        vulnerabilities: [
          {
            name: "lodash",
            version: "4.17.20",
            ids: ["CVE-2021-23337"],
            severity: "high",
            fixed: ["4.17.21"],
            file: "package.json",
            token: "lodash",
          },
        ],
      }),
    },
  };
  const out = (await vendorVulnerable.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "package.json");
  assert.equal(out[0].loc.line, 3);
  assert.equal(out[0].item, "lodash");
  assert.equal(out[0].severity, "error"); // "high" band -> error
  assert.deepEqual(out[0].data, {
    version: "4.17.20",
    ids: "CVE-2021-23337",
    severity: "high", // the raw band still fills the {{severity}} slot
    fixed: "4.17.21",
  });
});

// severity:auto - the check derives each finding's severity from the advisory's
// OSV band. high/critical -> error, moderate/medium -> warning, everything else
// (low, unknown) -> info. Nothing is skipped: every band yields one finding.
test("vendor-vulnerable: maps the OSV band to the finding severity", async () => {
  const severityFor = async (band) => {
    const pkg = '{\n  "dependencies": {\n    "lodash": "1.0.0"\n  }\n}';
    const ctx = {
      artifact: {
        files: new Map([["package.json", Buffer.from(pkg)]]),
        vendor: store({
          vulnerabilities: [
            {
              name: "lodash",
              version: "1.0.0",
              ids: ["X"],
              severity: band,
              fixed: [],
              file: "package.json",
              token: "lodash",
            },
          ],
        }),
      },
    };
    const out = (await vendorVulnerable.run(withManifest(ctx))).findings;
    assert.equal(out.length, 1); // reported, never dropped
    return out[0].severity;
  };
  assert.equal(await severityFor("critical"), "error");
  assert.equal(await severityFor("high"), "error");
  assert.equal(await severityFor("moderate"), "warning");
  assert.equal(await severityFor("medium"), "warning");
  assert.equal(await severityFor("low"), "info");
  assert.equal(await severityFor("unknown"), "info");
});

test("vendor-vulnerable: no recorded vulnerabilities -> no findings", async () => {
  const ctx = {
    artifact: { files: new Map(), vendor: store() },
  };
  assert.deepEqual(
    (await vendorVulnerable.run(withManifest(ctx))).findings,
    []
  );
});

// vendor-vuln-unknown is a pure reader of vendor.unaudited (verify.js does
// the github->npm resolution and decides what lands there). It emits one info per
// entry, anchored at its VENDOR source line.
test("vendor-vuln-unknown: one info per unaudited entry, at its VENDOR source line", async () => {
  const ghUrl = "https://cdn.jsdelivr.net/gh/javve/list.js@v2.3.1/dist/list.js";
  const vendorMd = `list.js\n${ghUrl}\n`;
  const ctx = {
    artifact: {
      files: new Map([["VENDOR.md", Buffer.from(vendorMd)]]),
      vendor: store({
        vendorFile: "VENDOR.md",
        unaudited: [
          { path: "vendor/list.js", source: ghUrl, repo: "javve/list.js" },
        ],
      }),
    },
  };
  const out = (await vendorVulnUnknown.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].item, ghUrl); // the source URL surfaces on the locus line
  assert.equal(out[0].file, "VENDOR.md");
  assert.equal(out[0].loc.line, 2); // the source URL line
});

test("vendor-vuln-unknown: no unaudited entries -> no findings", async () => {
  const ctx = { artifact: { files: new Map(), vendor: store() } };
  assert.deepEqual(
    (await vendorVulnUnknown.run(withManifest(ctx))).findings,
    []
  );
});

// A range resolves through the lock beside it, so the two ways that fails are two checks
// reading two lists. Each reports only its own: resolveVendor decides which case a
// dependency is in, so a submission is never told both to commit a lock and to regenerate
// the one it committed.
test("the two ranged-dependency checks read their own list, anchored in package.json", async () => {
  const pkg = '{\n  "dependencies": {\n    "lodash": "^4.17.21"\n  }\n}';
  const ctxWith = (vendor) => ({
    artifact: {
      files: new Map([["package.json", Buffer.from(pkg)]]),
      vendor: store(vendor),
    },
  });
  const dep = [{ name: "lodash", spec: "^4.17.21", section: "dependencies" }];

  // No lock committed at all.
  const missing = (
    await xpiLockFileMissing.run(withManifest(ctxWith({ unlocked: dep })))
  ).findings;
  assert.equal(missing.length, 1);
  assert.equal(missing[0].file, "package.json");
  assert.equal(missing[0].loc.line, 3);
  // Collapsed response: name + spec render together on the location line.
  assert.equal(missing[0].item, "lodash (^4.17.21)");

  // A lock, and it resolves nothing for the name.
  const invalid = (
    await xpiLockFileInvalid.run(withManifest(ctxWith({ unpinned: dep })))
  ).findings;
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0].loc.line, 3);
  assert.equal(invalid[0].item, "lodash (^4.17.21)");

  // Neither reads the other's list.
  assert.deepEqual(
    (await xpiLockFileMissing.run(withManifest(ctxWith({ unpinned: dep }))))
      .findings,
    []
  );
  assert.deepEqual(
    (await xpiLockFileInvalid.run(withManifest(ctxWith({ unlocked: dep }))))
      .findings,
    []
  );
});

// A comparison-sign-bearing spec reads correctly, not squared() 's unreadable brackets -
// see utf8ComparisonSigns (src/lib/util.js).
test("both ranged-dependency checks keep a comparison-sign spec readable", async () => {
  const pkg = '{\n  "dependencies": {\n    "lodash": ">=4.17.0 <5.0.0"\n  }\n}';
  const ctxWith = (vendor) => ({
    artifact: {
      files: new Map([["package.json", Buffer.from(pkg)]]),
      vendor: store(vendor),
    },
  });
  const dep = [{ name: "lodash", spec: ">=4.17.0 <5.0.0" }];

  const missing = (
    await xpiLockFileMissing.run(withManifest(ctxWith({ unlocked: dep })))
  ).findings;
  assert.equal(missing[0].item, "lodash (≥4.17.0 ＜5.0.0)");

  const invalid = (
    await xpiLockFileInvalid.run(withManifest(ctxWith({ unpinned: dep })))
  ).findings;
  assert.equal(invalid[0].item, "lodash (≥4.17.0 ＜5.0.0)");
});

test("unpinned-vendor-source: anchored on the VENDOR line, URL as the hint", async () => {
  const url = "https://unpkg.com/x/x.js";
  const ctx = {
    artifact: {
      files: new Map([["VENDOR", Buffer.from(`lib/x.js\n${url}\n`)]]),
      vendor: store({
        vendorFile: "VENDOR",
        results: [
          { path: "lib/x.js", source: url, outcome: "unpinned-source" },
        ],
      }),
    },
  };
  const out = (await unpinnedVendorSource.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "VENDOR"); // anchored on the VENDOR declaration
  assert.equal(out[0].loc.line, 2); // the line citing the source
  assert.equal(out[0].item, "lib/x.js"); // the vendored file -> {{item}}
  assert.equal(out[0].hint, url); // URL rides the locus line
});

test("vendor-modified: a modified result is a finding, but verified passes silently", async () => {
  const ctx = {
    artifact: {
      vendor: store({
        results: [
          { path: "a.js", source: "u1", outcome: "verified" },
          { path: "b.js", source: "u2", outcome: "modified" },
        ],
      }),
    },
  };
  const out = (await vendorModified.run(withManifest(ctx))).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "b.js");
  assert.equal(out[0].item, "b.js");
  assert.deepEqual(out[0].data, { url: "u2" });
});

test("vendor-unparseable: an unparsable VENDOR file is an error finding", async () => {
  const out = (
    await vendorUnparseable.run(
      withManifest({
        artifact: {
          files: new Map([
            ["VENDOR", Buffer.from("we bundle stuff, see docs")],
          ]),
          vendor: store({ unparsedVendor: true, vendorFile: "VENDOR" }),
        },
      })
    )
  ).findings;
  assert.equal(out.length, 1);
  assert.equal(out[0].file, "VENDOR");
  // No finding when the VENDOR parsed (or is absent).
  assert.equal(
    (
      await vendorUnparseable.run(
        withManifest({
          artifact: {
            files: new Map(),
            vendor: store({ unparsedVendor: false }),
          },
        })
      )
    ).findings.length,
    0
  );
});

// A bundled file is exempt from review because we fetched its declared source and
// the bytes matched. Nothing else earns it - so every way that can fail says the same
// thing, and all of them land in the untrusted family rather than in a manual step
// asking a reviewer to vouch for provenance they cannot check.
//
// markUntrusted then routes by readability, which is the whole point: a readable file
// can be reviewed as the developer's own code, an unreadable one cannot be reviewed at
// all and is rejected with a request for source.
test("every unverified outcome becomes untrusted, routed by readability", async () => {
  const MIN = "!function(e){return e}(1);".repeat(60);
  const READ = "export function hello() {\n  return 1;\n}\n";
  const build = (outcome, file, body) => ({
    files: new Map([[file, Buffer.from(body)]]),
    bundled: { classified: [], nonAuthored: new Set([file]), untrusted: [] },
    vendor: { results: [{ path: file, source: "https://x/y.js", outcome }] },
  });

  for (const outcome of ["untrusted", "unfetchable", "no-url", "not-popular"]) {
    const addon = build(outcome, "lib/read.js", READ);
    applyUnverifiedVendor(addon);
    assert.equal(addon.bundled.untrusted.length, 1, outcome);
    assert.equal(addon.bundled.untrusted[0].unreadable, false, outcome);
    // Readable: taken OUT of the skip set, so it is reviewed as authored code.
    assert.ok(!addon.bundled.nonAuthored.has("lib/read.js"), outcome);
    // The result is spent - it is nobody's manual review any more.
    assert.deepEqual(addon.vendor.results, [], outcome);
  }

  // Unreadable: nothing can review it, so it stays skipped and is rejected instead.
  const min = build("unfetchable", "lib/min.js", MIN);
  applyUnverifiedVendor(min);
  assert.equal(min.bundled.untrusted[0].unreadable, true);
  assert.ok(min.bundled.nonAuthored.has("lib/min.js"));

  // A verdict that already rejects keeps its own result - its check owns the file.
  const kept = build("modified", "lib/read.js", READ);
  applyUnverifiedVendor(kept);
  assert.equal(kept.bundled.untrusted.length, 0);
  assert.equal(kept.vendor.results.length, 1);
});

// ---- a dead network aborts, one dead load does not ----
// Every catch in the vendor and CDN paths turns an answer into a value: "not popular",
// "unfetchable", no CDN match. That is right for a host saying "no such thing" and wrong
// for a dead route or a host that gave no answer - it would silently reclassify a popular
// library as the developer's own code, and the report would look like a clean review of a
// different add-on. The transport raises those two as their own errors, so each catch
// site only has to not eat them (rethrowIfFatal).
//
// This is the guard against a NEW swallow site forgetting the rule: it asserts at the
// public entry points, not at the catches.

// No network: the host fails before any response, and so does the host the review reached
// before it, when one was.
const GONE = { fail: "ENOTFOUND", probe: { fail: "ENOTFOUND" } };

// A network on which every request the entry points below make about x@1.0.0 gets
// `response`, so whichever is asked first fails.
const failingNet = (response) => {
  const fails = seeded(response);
  return seededNet({
    osv: { query: { "x@1.0.0": fails }, batch: { "x@1.0.0": fails } },
    popularity: { npm: { x: fails } },
    sources: {
      bytes: { "https://unpkg.com/x@1.0.0/x.js": fails },
      meta: { "https://unpkg.com/x@1.0.0/?meta": fails },
    },
  });
};
const goneNet = () => failingNet(GONE);

test("a NetworkGoneError propagates out of every vendor entry point", async () => {
  const vendorStore = () => ({
    entries: [
      {
        path: "lib/x.js",
        sourceUrl: "https://unpkg.com/x@1.0.0/x.js",
        trusted: true,
        pinned: true,
        kind: "file",
      },
    ],
    packages: [{ name: "x", version: "1.0.0" }],
    githubDeps: [],
    lockPackages: [
      {
        name: "x",
        version: "1.0.0",
        dev: false,
        direct: true,
        file: "package-lock.json",
        token: "node_modules/x",
      },
    ],
    results: [],
    vulnerabilities: [],
    devVulnerabilities: [],
    unpopularDeps: [],
    unaudited: [],
    set: new Set(),
    folders: new Set(),
    vendorFile: "VENDOR.md",
  });

  await assert.rejects(
    () =>
      verifyVendor(addonWith({ "lib/x.js": "x" }, vendorStore()), goneNet()),
    NetworkGoneError,
    "verifyVendor"
  );
  await assert.rejects(
    () =>
      verifyVendorDeclarations(
        addonWith({ "lib/x.js": "x" }, vendorStore()),
        goneNet()
      ),
    NetworkGoneError,
    "verifyVendorDeclarations"
  );
  await assert.rejects(
    () =>
      verifyScaDependencies(
        addonWith({ "lib/x.js": "x" }, vendorStore()),
        goneNet()
      ),
    NetworkGoneError,
    "verifyScaDependencies"
  );
  await assert.rejects(
    () => isPopular({ kind: "npm", pkg: "x" }, goneNet()),
    NetworkGoneError,
    "isPopular - the reclassification this protects"
  );
});

// A host that gave no answer stops the review the same way, from every entry point.
test("a NoAnswerError propagates out of every vendor entry point", async () => {
  const silent = () => failingNet({ status: 503 });
  const vendorStore = () => ({
    entries: [
      {
        path: "lib/x.js",
        sourceUrl: "https://unpkg.com/x@1.0.0/x.js",
        trusted: true,
        pinned: true,
        kind: "file",
      },
    ],
    packages: [{ name: "x", version: "1.0.0" }],
    githubDeps: [],
    lockPackages: [
      {
        name: "x",
        version: "1.0.0",
        dev: false,
        direct: true,
        file: "package-lock.json",
        token: "node_modules/x",
      },
    ],
    results: [],
    vulnerabilities: [],
    devVulnerabilities: [],
    unpopularDeps: [],
    unaudited: [],
    set: new Set(),
    folders: new Set(),
    vendorFile: "VENDOR.md",
  });
  await assert.rejects(
    verifyVendor(addonWith({ "lib/x.js": "x" }, vendorStore()), silent()),
    NoAnswerError
  );
  await assert.rejects(
    verifyVendorDeclarations(
      addonWith({ "lib/x.js": "x" }, vendorStore()),
      silent()
    ),
    NoAnswerError
  );
  await assert.rejects(
    verifyScaDependencies(
      addonWith({ "lib/x.js": "x" }, vendorStore()),
      silent()
    ),
    NoAnswerError
  );
  await assert.rejects(
    isPopular({ kind: "npm", pkg: "x" }, silent()),
    NoAnswerError
  );
});

// GitHub's stars gate the same way: only its 404 is no reading. Silence read as one would
// let a low-star GitHub install through unrecorded.
test("a GitHub popularity lookup that gets no answer ends the review", async () => {
  const silent = () =>
    seededNet({
      popularity: { github: { "u/widget": seeded({ status: 503 }) } },
    });
  await assert.rejects(
    isPopular({ kind: "github", repo: "u/widget" }, silent()),
    NoAnswerError
  );
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({ lockGithubInstalls: [ghLocked("widget", "u/widget")] })
  );
  await assert.rejects(verifyScaDependencies(addon, silent()), NoAnswerError);
});

// ---- grouping the entries that share one npm package ----
// A bundled library is many files from one release, declared one line each. Verified
// a file at a time, the release was fetched, asked about and audited once PER FILE:
// the add-on that prompted this shipped 34 files of one package and made 102 requests
// for what three answer. The group is the unit of network work and nothing else -
// every entry still reports on its own, and still answers for its own declared path.

const GROUP_BASE = "https://cdn.jsdelivr.net/npm/@scope/widget@1.2.3/dist";
const GROUP_TGZ = "https://registry.npmjs.org/@scope/widget/-/widget-1.2.3.tgz";

// @scope/widget@1.2.3 as OSV and npm answer for it, serving the sources given (URL -> body).
const widgetNet = (bytes, missing = []) =>
  seededNet({
    osv: { query: { "@scope/widget@1.2.3": {} } },
    popularity: { npm: { "@scope/widget": POPULAR } },
    sources: { bytes, missing },
  });

// The source downloads a review sent (observed), in order.
const downloads = (sent) =>
  sent.filter((r) => r.kind === "bytes").map((r) => r.url);

// Two entries on one package, the shape every grouped test starts from.
const groupAddon = (files = { "lib/a.js": "A\n", "lib/b.js": "B\n" }) =>
  addonWith(
    files,
    store({
      set: new Set(Object.keys(files)),
      entries: [
        pinnedEntry("lib/a.js", `${GROUP_BASE}/a.js`),
        pinnedEntry("lib/b.js", `${GROUP_BASE}/b.js`),
      ],
    })
  );

// The whole point: one request for the package, and none for the files. If the file
// URLs were still fetched the grouping would be pure overhead, so they are not seeded
// here, and a download of one would end the test.
test("vendor grouping: two entries on one package fetch the tarball once, and no file URLs", async () => {
  const addon = groupAddon();
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  const { net, sent } = observed(widgetNet({ [GROUP_TGZ]: tgz }));
  await verifyVendorDeclarations(addon, net);
  assert.deepEqual(
    downloads(sent),
    [GROUP_TGZ],
    "the package, and nothing else"
  );
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: `${GROUP_BASE}/a.js`, outcome: "verified" },
    { path: "lib/b.js", source: `${GROUP_BASE}/b.js`, outcome: "verified" },
  ]);
});

// Grouping must not be visible in the report. Each row keeps its own path and its own
// declared URL, because vendor-modified narrates "verified against <url>" per row and
// markUntrusted needs a path that is a packaged file - a row naming the package would
// be neither.
test("vendor grouping: each grouped entry keeps its own row and source URL", async () => {
  const addon = groupAddon({ "lib/a.js": "A\n", "lib/b.js": "DIFFERENT\n" });
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  await verifyVendorDeclarations(addon, widgetNet({ [GROUP_TGZ]: tgz }));
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: `${GROUP_BASE}/a.js`, outcome: "verified" },
    { path: "lib/b.js", source: `${GROUP_BASE}/b.js`, outcome: "modified" },
  ]);
});

// auditNpm appends a record per call, so a package declared 34 times was recorded 34
// times - the same advisory, 34 findings. The audit belongs to the package now.
test("vendor grouping: a package two entries share is OSV-audited once", async () => {
  const addon = groupAddon();
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  const { net, sent } = observed(widgetNet({ [GROUP_TGZ]: tgz }));
  await verifyVendorDeclarations(addon, net);
  const queries = osvQueries(sent);
  assert.equal(queries.length, 1, "one audit for the one package");
  assert.deepEqual(queries[0].body.package, {
    name: "@scope/widget",
    ecosystem: "npm",
  });
});

// The invariant that makes grouping free: the claim is still "these are the bytes
// published at THIS path", not the weaker "these bytes are somewhere in the package".
// Without it a declaration could name any file of the package and pass.
test("vendor grouping: bytes published elsewhere in the package are still modified", async () => {
  const addon = groupAddon({ "lib/a.js": "A\n", "lib/b.js": "A\n" });
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  await verifyVendorDeclarations(addon, widgetNet({ [GROUP_TGZ]: tgz }));
  assert.equal(
    addon.vendor.results.find((r) => r.path === "lib/b.js").outcome,
    "modified",
    "b.js holds a.js's bytes, which is not what it declared"
  );
});

// A path the package does not publish is not evidence the file was modified - a CDN
// may spell a path differently. Ask that entry's own URL rather than reject it over
// the shape of a URL.
test("vendor grouping: a path the package does not publish falls back to its own URL", async () => {
  const addon = groupAddon();
  const tgz = makeTgz({ "package/dist/a.js": "A\n" }); // no b.js
  await verifyVendorDeclarations(
    addon,
    widgetNet({ [GROUP_TGZ]: tgz, [`${GROUP_BASE}/b.js`]: "B\n" })
  );
  assert.deepEqual(
    addon.vendor.results.map((r) => r.outcome),
    ["verified", "verified"],
    "b.js verified against the URL it declared"
  );
});

// A failed grouping must cost the OLD number of requests and the OLD verdict, never a
// worse one: the files are simply verified the way they were before.
test("vendor grouping: an unfetchable package falls back to per-file verification", async () => {
  const addon = groupAddon();
  await verifyVendorDeclarations(
    addon,
    widgetNet(
      { [`${GROUP_BASE}/a.js`]: "A\n", [`${GROUP_BASE}/b.js`]: "B\n" },
      [GROUP_TGZ]
    )
  );
  assert.deepEqual(
    addon.vendor.results.map((r) => r.outcome),
    ["verified", "verified"]
  );
});

// One file is not worth a whole package, so a lone entry behaves exactly as it always
// did. If this stops holding, every single-file declaration starts downloading a
// package to check one file.
test("vendor grouping: a lone entry is fetched from its own URL, never via the package", async () => {
  const url = `${GROUP_BASE}/a.js`;
  const addon = addonWith(
    { "lib/a.js": "A\n" },
    store({
      set: new Set(["lib/a.js"]),
      entries: [pinnedEntry("lib/a.js", url)],
    })
  );
  // Only the file's own URL is seeded, so a package download would end the test.
  await verifyVendorDeclarations(addon, widgetNet({ [url]: "A\n" }));
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: url, outcome: "verified" },
  ]);
});

// The tarball URL is constructed rather than looked up, so the construction has to be
// held to the same parser every declared source goes through - an unparseable one
// would be fetched from a host nobody vetted.
test("vendor grouping: the constructed package URL classifies as a pinned tarball", async () => {
  const src = classifySource(GROUP_TGZ);
  assert.equal(src.trusted, true);
  assert.equal(src.tarball, true);
  assert.equal(src.pkg, "@scope/widget");
  assert.equal(src.version, "1.2.3");
});

// Only file entries on a pinned npm source are grouped. A folder is verified as a
// folder, a declared .tgz already fetches the package, and a github source has no
// package to group by - each keeps its own path, and its own audit.
test("vendor grouping: folder, github and unpinned entries are left alone", async () => {
  const ghUrl = "https://raw.githubusercontent.com/o/r/v1.0.0/x.js";
  const addon = addonWith(
    { "lib/x.js": "X\n", "lib/y.js": "Y\n" },
    store({
      set: new Set(["lib/x.js", "lib/y.js"]),
      entries: [
        pinnedEntry("lib/x.js", ghUrl),
        {
          path: "lib/y.js",
          sourceUrl: "https://unpkg.com/widget/dist/y.js", // no version: unpinned
          trusted: true,
          pinned: false,
        },
      ],
    })
  );
  await verifyVendorDeclarations(
    addon,
    seededNet({
      popularity: {
        github: {
          "o/r": { stargazers_count: 5000 },
          "o/r/git/matching-refs/tags/v1.0.0": [{ ref: "refs/tags/v1.0.0" }],
        },
      },
      // No npm release of the repo's name answers for it.
      sources: {
        bytes: { [ghUrl]: "X\n" },
        missing: ["https://unpkg.com/r@1.0.0/?meta"],
      },
    })
  );
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/x.js", source: ghUrl, outcome: "verified" },
  ]);
});

// ---- a directory declaration against an npm package ----
// One line covering a whole vendored release, which is what a developer shipping
// dozens of files from one package actually wants - and what vendor-ambiguous-source
// already tells them to write. Until now only a github /tree/ URL could answer for a
// directory. A CDN one answers 200 with an HTML listing, so the FETCH succeeded and
// the unzip failed, recording every file under the directory as unfetchable.

const FOLDER_CDN = "https://cdn.jsdelivr.net/npm/widget@1.2.3/dist/";
const FOLDER_TGZ = "https://registry.npmjs.org/widget/-/widget-1.2.3.tgz";

const folderEntry = (sourceUrl) => ({
  path: "lib",
  kind: "folder",
  sourceUrl,
  trusted: true,
  pinned: true,
});

// widget@1.2.3 as npm answers for it, serving its registry tarball `tgz`.
const folderNet = (tgz) =>
  seededNet({
    popularity: { npm: { widget: POPULAR } },
    sources: { bytes: { [FOLDER_TGZ]: tgz } },
  });

// The package is taken from the URL and its own tarball answers for the directory.
// Only the tarball is served here, so nothing can pass by way of a file URL.
test("verifyFolder: a CDN directory URL resolves to that package's tarball", async () => {
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  const addon = addonWith(
    { "lib/a.js": "A\n", "lib/b.js": "B\n" },
    store({ folders: new Set(["lib"]), entries: [folderEntry(FOLDER_CDN)] })
  );
  const { net, sent } = observed(folderNet(tgz));
  await verifyVendorDeclarations(addon, net);
  assert.deepEqual(downloads(sent), [FOLDER_TGZ]);
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: FOLDER_CDN, outcome: "verified" },
    { path: "lib/b.js", source: FOLDER_CDN, outcome: "verified" },
  ]);
});

// The form that says outright which package answers. It is fetched as given, with no
// URL to reconstruct.
test("verifyFolder: a registry tarball directory source is fetched as given", async () => {
  const tgz = makeTgz({ "package/dist/a.js": "A\n" });
  const addon = addonWith(
    { "lib/a.js": "A\n" },
    store({ folders: new Set(["lib"]), entries: [folderEntry(FOLDER_TGZ)] })
  );
  await verifyVendorDeclarations(addon, folderNet(tgz));
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: FOLDER_TGZ, outcome: "verified" },
  ]);
});

// A directory covers what sits under it, so a file nobody named is verified with the
// rest - which is the whole reason to prefer one line over one line per file.
test("verifyFolder: a file the declaration never names is covered too", async () => {
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/LICENSE": "MIT\n",
  });
  const addon = addonWith(
    { "lib/a.js": "A\n", "lib/LICENSE.txt": "MIT\n" },
    store({ folders: new Set(["lib"]), entries: [folderEntry(FOLDER_CDN)] })
  );
  await verifyVendorDeclarations(addon, folderNet(tgz));
  assert.deepEqual(
    addon.vendor.results.map((r) => [r.path, r.outcome]),
    [
      ["lib/a.js", "verified"],
      ["lib/LICENSE.txt", "verified"],
    ]
  );
});

// Covering a directory is not the same as trusting whatever is in it: a file the
// package does not publish is still reported.
test("verifyFolder: a file the package does not publish is modified", async () => {
  const tgz = makeTgz({ "package/dist/a.js": "A\n" });
  const addon = addonWith(
    { "lib/a.js": "A\n", "lib/mine.js": "MINE\n" },
    store({ folders: new Set(["lib"]), entries: [folderEntry(FOLDER_CDN)] })
  );
  await verifyVendorDeclarations(addon, folderNet(tgz));
  assert.deepEqual(
    addon.vendor.results.map((r) => [r.path, r.outcome]),
    [
      ["lib/a.js", "verified"],
      ["lib/mine.js", "modified"],
    ]
  );
});

// One directory is one package, so it is one reading however many files it holds.
test("verifyFolder: the package of a directory is asked about once", async () => {
  const tgz = makeTgz({
    "package/dist/a.js": "A\n",
    "package/dist/b.js": "B\n",
  });
  const addon = addonWith(
    { "lib/a.js": "A\n", "lib/b.js": "B\n" },
    store({ folders: new Set(["lib"]), entries: [folderEntry(FOLDER_CDN)] })
  );
  const { net, sent } = observed(folderNet(tgz));
  await verifyVendorDeclarations(addon, net);
  assert.equal(popularityAsks(sent).length, 1);
});

// ---- asking about a package once ----
// The bug behind all of this: api.npmjs.org answers a burst with 429, isPopular
// swallowed every failure into `false`, and `false` means "not widely used" - so an
// add-on declaring one package across 34 files demoted its own library, differently on
// every run.
//
// Two things fix it, and they live in different places now. Spacing a host and retrying
// its refusals is every request's problem, not this lookup's, so it moved to the one
// place all of them pass through - asserted in tests/unit/net.test.js, which can drive
// it because it sits below the transport these tests inject. What is left here is the
// half that is specific to popularity, and the half that matters most, because it
// removes requests rather than spacing them: the memo.

// The memo is the fix that matters most, because it removes the requests rather than
// spacing them: the add-on that exposed this declared ONE package across 34 files.
test("isPopular: the memo answers once for a package two entries share", async () => {
  const { net, sent } = observed(
    seededNet({ popularity: { npm: { widget: POPULAR } } })
  );
  const memo = new Map();
  assert.equal(
    await isPopular({ kind: "npm", pkg: "widget" }, net, memo),
    true
  );
  assert.equal(
    await isPopular({ kind: "npm", pkg: "widget" }, net, memo),
    true
  );
  assert.equal(
    popularityAsks(sent).length,
    1,
    "asked once for the two entries"
  );
});

// Without a memo nothing is remembered, which is what keeps every caller that does
// not pass one behaving exactly as it did.
test("isPopular: with no memo every ask reaches the host", async () => {
  const { net, sent } = observed(
    seededNet({ popularity: { npm: { widget: POPULAR } } })
  );
  await isPopular({ kind: "npm", pkg: "widget" }, net);
  await isPopular({ kind: "npm", pkg: "widget" }, net);
  assert.equal(popularityAsks(sent).length, 2);
});

// Provenance still short-circuits the whole thing, so a first-party source costs no
// request at all - and therefore none of the budget the rest of the run needs.
test("isPopular: a trusted github org is never asked about", async () => {
  // Nothing is answered, so a lookup would end the test.
  assert.equal(
    await isPopular(
      { kind: "github", repo: "thunderbird/webext-support" },
      seededNet()
    ),
    true
  );
});

// The declarations a review verifies go through the store's memo, so one package
// declared across several files is one request no matter how many files there are.
test("verifyVendorDeclarations: a package two entries share is looked up once", async () => {
  const base = "https://unpkg.com/widget@1.2.3/dist";
  const addon = addonWith(
    { "lib/a.js": "A\n", "lib/b.js": "B\n" },
    store({
      set: new Set(["lib/a.js", "lib/b.js"]),
      entries: [
        pinnedEntry("lib/a.js", `${base}/a.js`),
        pinnedEntry("lib/b.js", `${base}/b.js`),
      ],
    })
  );
  const { net, sent } = observed(
    seededNet({
      osv: { query: { "widget@1.2.3": {} } },
      popularity: { npm: { widget: POPULAR } },
      sources: {
        bytes: { [`${base}/a.js`]: "A\n", [`${base}/b.js`]: "B\n" },
        missing: ["https://registry.npmjs.org/widget/-/widget-1.2.3.tgz"],
      },
    })
  );
  await verifyVendorDeclarations(addon, net);
  assert.deepEqual(addon.vendor.results, [
    { path: "lib/a.js", source: `${base}/a.js`, outcome: "verified" },
    { path: "lib/b.js", source: `${base}/b.js`, outcome: "verified" },
  ]);
  assert.equal(
    popularityAsks(sent).length,
    1,
    "one reading for the one package"
  );
});

// The regression the whole change must not cause: a package that really is below the
// bar is still not popular, and the file is still demoted.
test("verifyVendorDeclarations: a below-bar reading still records not-popular", async () => {
  const url = "https://unpkg.com/widget@1.2.3/a.js";
  const addon = addonWith(
    { "a.js": "BODY\n" },
    store({ set: new Set(["a.js"]), entries: [pinnedEntry("a.js", url)] })
  );
  await verifyVendorDeclarations(
    addon,
    seededNet({
      osv: { query: { "widget@1.2.3": {} } },
      popularity: { npm: { widget: { downloads: 12 } } },
      sources: { bytes: { [url]: "BODY\n" } },
    })
  );
  assert.deepEqual(addon.vendor.results, [
    { path: "a.js", source: url, outcome: "not-popular" },
  ]);
});

// The other half, and the one every golden rests on: a 404 is an answer, read as a value -
// from every host but OSV, which answers an unknown package with an empty 200 (askOsv). The
// fixture harness answers every other URL it does not know with one, so a fixture run must
// stay a clean review with no matches - never an abort.
test("a 404 is read as an answer, not fatal", async () => {
  // Every host answers 404 - what the fixture harness does for a URL it has no entry for -
  // and OSV answers as it does for a package it has no record of.
  const deadLoad = seededNet({
    osv: { query: { "x@1.0.0": {} } },
    popularity: { npm: { x: null } },
    sources: { missing: ["https://unpkg.com/x@1.0.0/x.js"] },
  });
  assert.equal(await isPopular({ kind: "npm", pkg: "x" }, deadLoad), false);
  const addon = addonWith(
    { "lib/x.js": "x" },
    {
      entries: [
        {
          path: "lib/x.js",
          sourceUrl: "https://unpkg.com/x@1.0.0/x.js",
          trusted: true,
          pinned: true,
          kind: "file",
        },
      ],
      packages: [],
      githubDeps: [],
      results: [],
      vulnerabilities: [],
      devVulnerabilities: [],
      unpopularDeps: [],
      unaudited: [],
      set: new Set(),
      folders: new Set(),
      vendorFile: "VENDOR.md",
    }
  );
  await verifyVendorDeclarations(addon, deadLoad);
  assert.deepEqual(
    addon.vendor.results.map((r) => r.outcome),
    ["unfetchable"]
  );
});

// ---- auditLockedPackages (the lock-file tree audit) ----

/** An OSV advisory record as /v1/vulns/<id> serves it. */
const advisory = (id, severity, fixed, name) => ({
  id,
  database_specific: { severity },
  affected: [
    {
      package: { ecosystem: "npm", name },
      ranges: [{ events: [{ fixed }] }],
    },
  ],
});

/** A lock entry as lockedPackages produces one. */
const locked = (name, version, dev = false, direct = false) => ({
  name,
  version,
  dev,
  direct,
  file: "package-lock.json",
  token: `node_modules/${name}`,
});

// The whole reason the tree audit exists: the advisory is on a package the
// submission never declared, so nothing in package.json could have found it. It
// anchors at the lock file, where the reviewer can actually see the entry.
test("auditLockedPackages: an undeclared HIGH is recorded with its lock anchor", async () => {
  const addon = addonWith(
    { "package.json": "{}", "package-lock.json": "{}" },
    store({ lockPackages: [locked("nth-check", "2.0.0")] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: { "nth-check@2.0.0": { vulns: [{ id: "GHSA-tree" }] } },
        advisories: {
          "GHSA-tree": advisory("GHSA-tree", "HIGH", "2.0.1", "nth-check"),
        },
      },
    })
  );
  assert.deepEqual(addon.vendor.treeVulnerabilities, [
    {
      name: "nth-check",
      version: "2.0.0",
      ids: ["GHSA-tree"],
      severity: "high",
      fixed: ["2.0.1"],
      file: "package-lock.json",
      token: "node_modules/nth-check",
    },
  ]);
  assert.deepEqual(addon.vendor.treeDevVulnerabilities, []);
});

// A package nobody chose is worth the developer's attention when it fails the
// review, not when it merely appears in one - so anything under high produces
// nothing at all, rather than an info finding buried in a list of hundreds.
test("auditLockedPackages: a moderate or low advisory is not recorded", async () => {
  const addon = addonWith(
    { "package.json": "{}" },
    store({
      lockPackages: [locked("mid", "1.0.0"), locked("small", "1.0.0")],
    })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: {
          "mid@1.0.0": { vulns: [{ id: "GHSA-mid" }] },
          "small@1.0.0": { vulns: [{ id: "GHSA-low" }] },
        },
        advisories: {
          "GHSA-mid": advisory("GHSA-mid", "MODERATE", "1.0.1", "mid"),
          "GHSA-low": advisory("GHSA-low", "LOW", "1.0.1", "small"),
        },
      },
    })
  );
  assert.deepEqual(addon.vendor.treeVulnerabilities, []);
  assert.deepEqual(addon.vendor.treeDevVulnerabilities, []);
});

// The two halves ask the developer different things - one about shipped code,
// one about what runs on the reviewer's machine - so the lock's dev flag decides
// which check reports it.
test("auditLockedPackages: a build-time package routes to the dev set", async () => {
  const addon = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("serialize-javascript", "6.0.2", true)] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: {
          "serialize-javascript@6.0.2": { vulns: [{ id: "GHSA-dev" }] },
        },
        advisories: {
          "GHSA-dev": advisory(
            "GHSA-dev",
            "HIGH",
            "6.0.3",
            "serialize-javascript"
          ),
        },
      },
    })
  );
  assert.deepEqual(addon.vendor.treeVulnerabilities, []);
  assert.equal(addon.vendor.treeDevVulnerabilities.length, 1);
  assert.equal(
    addon.vendor.treeDevVulnerabilities[0].name,
    "serialize-javascript"
  );
});

// Declared and pulled-in packages are asked about in the same batch - the single-package
// endpoint is never used in a source review.
test("auditLockedPackages: declared packages share the one batch", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [
        locked("marked", "4.0.0", false, true),
        locked("webpack", "5.0.0", true, true),
        locked("deep", "1.0.0"),
      ],
    })
  );
  const { net, sent } = observed(
    seededNet({
      osv: {
        batch: { "marked@4.0.0": {}, "webpack@5.0.0": {}, "deep@1.0.0": {} },
      },
      popularity: { npm: { marked: POPULAR, webpack: POPULAR } },
    })
  );
  await verifyScaDependencies(addon, net);
  assert.deepEqual(
    batches(sent)[0].queries.map((q) => q.package.name),
    ["marked", "webpack", "deep"]
  );
  assert.deepEqual(osvQueries(sent), []);
});

// One request carrying a whole large tree is refused by the endpoint, so the
// queue is chunked - and the chunks must together cover every package exactly
// once, in order, because the answers come back positionally.
test("auditLockedPackages: the queue is chunked, covering every package once", async () => {
  const lockPackages = Array.from({ length: 250 }, (_, i) =>
    locked(`pkg-${String(i).padStart(3, "0")}`, "1.0.0")
  );
  const addon = addonWith({ "package.json": "{}" }, store({ lockPackages }));
  const { net, sent } = observed(
    seededNet({
      osv: {
        batch: Object.fromEntries(
          lockPackages.map((p) => [`${p.name}@${p.version}`, {}])
        ),
      },
    })
  );
  await verifyScaDependencies(addon, net);
  assert.deepEqual(
    batches(sent).map((b) => b.queries.length),
    [200, 50]
  );
  assert.deepEqual(
    batches(sent).flatMap((b) => b.queries.map((q) => q.package.name)),
    lockPackages.map((p) => p.name)
  );
});

// The endpoint says nothing about which package each answer is for - only its
// position - so a reply that leaves a package without a result is no answer. Read as one,
// the unanswered package would pass as having no advisories.
test("auditLockedPackages: a short results array is no answer", async () => {
  const lockPackages = [locked("first", "1.0.0"), locked("second", "1.0.0")];
  for (const batch of [
    { results: [{ vulns: [{ id: "GHSA-one" }] }] },
    { results: [] },
    {},
    { results: [{}, null] },
  ]) {
    const addon = addonWith({ "package.json": "{}" }, store({ lockPackages }));
    const short = seededNet({
      osv: { batch: { "first@1.0.0": seeded({ status: 200, json: batch }) } },
    });
    await assert.rejects(
      verifyScaDependencies(addon, short),
      NoAnswerError,
      JSON.stringify(batch)
    );
  }
});

// One advisory routinely affects several packages in the same tree. Fetching it
// once per package would multiply the requests for no new information: the run's OSV
// cache, which every review asks OSV through, answers the repeat.
test("auditLockedPackages: an advisory affecting two packages is fetched once", async () => {
  const addon = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("a", "1.0.0"), locked("b", "1.0.0")] })
  );
  const dir = seedWorkCache({
    osv: osvEntries({
      batch: {
        "a@1.0.0": { vulns: [{ id: "GHSA-shared" }] },
        "b@1.0.0": { vulns: [{ id: "GHSA-shared" }] },
      },
      // The advisory is OSV's response, played in place of OSV and kept like a live
      // answer. What passes the run's cache on to the transport is what the run asks of OSV.
      advisories: {
        "GHSA-shared": seeded({
          status: 200,
          json: advisory("GHSA-shared", "HIGH", "1.0.1", "a"),
        }),
      },
    }),
  });
  const { net, sent } = observed(defaultNet);
  await verifyScaDependencies(addon, withRunCache(net, runCache(dir, dir)));
  assert.equal(sentTo(sent, VENDOR_OSV_VULN_API).length, 1);
  assert.deepEqual(
    addon.vendor.treeVulnerabilities.map((v) => v.name),
    ["a", "b"]
  );
});

// A 404 from OSV - for a batch, or for an advisory it listed - is no answer, and ends the run:
// read as one, it would drop advisories and report the rest of the tree as clean.
test("auditLockedPackages: an OSV 404 for a batch or a hydration ends the run", async () => {
  const noAnswer = (path) => (err) =>
    err instanceof NoAnswerError &&
    err.message.includes(`api.osv.dev/v1/${path}`) &&
    err.message.includes("(HTTP 404)");
  const batchDown = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("x", "1.0.0")] })
  );
  const batchNet = seededNet({
    osv: { batch: { "x@1.0.0": seeded({ status: 404 }) } },
  });
  await assert.rejects(
    verifyScaDependencies(batchDown, batchNet),
    noAnswer("querybatch")
  );
  assert.deepEqual(batchDown.vendor.treeVulnerabilities, []);

  const hydrationDown = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("x", "1.0.0")] })
  );
  const hydrateNet = seededNet({
    osv: {
      batch: { "x@1.0.0": { vulns: [{ id: "GHSA-x" }] } },
      advisories: { "GHSA-x": seeded({ status: 404 }) },
    },
  });
  await assert.rejects(
    verifyScaDependencies(hydrationDown, hydrateNet),
    noAnswer("vulns/GHSA-x")
  );
  assert.deepEqual(hydrationDown.vendor.treeVulnerabilities, []);
});

// The case the test above cannot reach: enough packages to need a SECOND chunk,
// with OSV answering 404 for it after the first has already answered. The run ends, and
// nothing of the first chunk was published: a partial tree reads exactly like a clean one.
test("auditLockedPackages: an answered chunk is never published when a later one fails", async () => {
  const lockPackages = Array.from({ length: 250 }, (_, i) =>
    locked(`pkg-${String(i).padStart(3, "0")}`, "1.0.0")
  );
  const addon = addonWith({ "package.json": "{}" }, store({ lockPackages }));
  // The first chunk is answered, and OSV answers 404 for the second.
  const { net: flaky, sent } = observed(
    seededNet({
      osv: {
        batch: Object.fromEntries(
          lockPackages.map((p, i) => [
            `${p.name}@${p.version}`,
            i < 200
              ? { vulns: [{ id: "GHSA-everywhere" }] }
              : seeded({ status: 404 }),
          ])
        ),
        advisories: {
          "GHSA-everywhere": advisory(
            "GHSA-everywhere",
            "HIGH",
            "2.0.0",
            "pkg"
          ),
        },
      },
    })
  );
  await assert.rejects(
    verifyScaDependencies(addon, flaky),
    (err) => err instanceof NoAnswerError
  );
  assert.equal(
    batches(sent).length,
    2,
    "the first chunk must really have answered"
  );
  assert.deepEqual(addon.vendor.treeVulnerabilities, []);
  assert.deepEqual(addon.vendor.treeDevVulnerabilities, []);
});

// OSV's malicious-package records state no severity at all, so a band rule alone
// discards them - and "this package is malicious" is the strongest thing the
// advisory database can say about a package nobody chose to install. It is read as
// critical, so the band rule keeps it.
test("auditLockedPackages: a malicious-package advisory is recorded as critical", async () => {
  const addon = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("evil-pkg", "1.0.0")] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: { "evil-pkg@1.0.0": { vulns: [{ id: "MAL-2023-462" }] } },
        // As OSV really serves one: no database_specific.severity, no severity[].
        advisories: {
          "MAL-2023-462": {
            id: "MAL-2023-462",
            summary: "Malicious code in evil-pkg",
          },
        },
      },
    })
  );
  assert.deepEqual(
    addon.vendor.treeVulnerabilities.map((v) => [v.name, v.severity, v.ids]),
    [["evil-pkg", "critical", ["MAL-2023-462"]]]
  );
});

// The same advisory on a package the lock marks as declared goes to vendor-vulnerable,
// whose severity is auto - and critical maps to an error, so it rejects like any other
// critical advisory rather than landing as info.
test("a malicious advisory on a declared package is a vendor-vulnerable error", async () => {
  const addon = addonWith(
    { "package-lock.json": '{\n  "node_modules/evil-pkg": {}\n}' },
    store({ lockPackages: [locked("evil-pkg", "1.0.0", false, true)] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({
      osv: {
        batch: { "evil-pkg@1.0.0": { vulns: [{ id: "MAL-2023-462" }] } },
        advisories: { "MAL-2023-462": { id: "MAL-2023-462" } },
      },
      popularity: { npm: { "evil-pkg": { downloads: 99999 } } },
    })
  );
  const out = (await vendorVulnerable.run(withManifest({ artifact: addon })))
    .findings;
  assert.deepEqual(
    out.map((f) => [f.item, f.severity, f.data.severity]),
    [["evil-pkg", "error", "critical"]]
  );
});

// An XPI-shipped library is audited one package at a time (auditNpm), and a malicious
// advisory there is an error too.
test("a malicious advisory on an XPI-shipped library is a vendor-vulnerable error", async () => {
  const body = "LIB\n";
  const sri = `sha256-${createHash("sha256").update(body).digest("base64")}`;
  const addon = addonWith(
    {
      "vendor/lib.js": body,
      "package.json": '{"dependencies":{"evil-pkg":"1.0.0"}}',
    },
    store({ packages: [{ name: "evil-pkg", version: "1.0.0" }] })
  );
  const listing = { files: [{ path: "/dist/lib.js", integrity: sri }] };
  await verifyVendor(
    addon,
    listed("https://unpkg.com/evil-pkg@1.0.0/?meta", listing, {
      osv: { query: { "evil-pkg@1.0.0": { vulns: [{ id: "MAL-2024-1" }] } } },
      popularity: { npm: { "evil-pkg": POPULAR } },
    })
  );
  const out = (await vendorVulnerable.run(withManifest({ artifact: addon })))
    .findings;
  assert.deepEqual(
    out.map((f) => [f.item, f.severity, f.data.severity]),
    [["evil-pkg", "error", "critical"]]
  );
});

// `results` is checked for being an array. Each entry's `vulns` must be too, or
// a malformed answer throws out of the audit and takes the whole review with it.
test("auditLockedPackages: a non-array vulns field does not abort the review", async () => {
  const addon = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("x", "1.0.0")] })
  );
  await verifyScaDependencies(
    addon,
    seededNet({ osv: { batch: { "x@1.0.0": { vulns: 5 } } } })
  );
  assert.deepEqual(addon.vendor.treeVulnerabilities, []);
});

// A library the archive vendors (a VENDOR file entry) AND installs is reported once: the
// VENDOR-file audit already recorded that exact release - as an advisory or as a policy
// hit - so the lock audit leaves it alone. A different version of the same name is a
// different release, and is still asked about.
test("auditLockedPackages: a release the VENDOR-file audit recorded is reported once", async () => {
  const vendored = {
    name: "lodash",
    version: "4.17.20",
    ids: ["CVE-1"],
    severity: "high",
    fixed: [],
    file: "VENDOR.md",
    token: "https://unpkg.com/lodash@4.17.20/lodash.js",
  };
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      vulnerabilities: [vendored],
      blocked: [
        {
          name: "jquery",
          version: "1.7.2",
          status: "banned",
          reason: "old",
          file: "VENDOR.md",
          token: "x",
        },
      ],
      lockPackages: [
        locked("jquery", "1.7.2", false, true),
        locked("lodash", "4.17.20", false, true),
        locked("lodash", "4.17.21"),
      ],
    })
  );
  const { net, sent } = observed(
    seededNet({
      osv: { batch: { "lodash@4.17.21": { vulns: [] } } },
      popularity: { npm: { jquery: POPULAR, lodash: POPULAR } },
    })
  );
  await verifyScaDependencies(addon, net, JQUERY_BLOCK);
  assert.deepEqual(
    batches(sent)[0].queries.map((q) => `${q.package.name}@${q.version}`),
    ["lodash@4.17.21"]
  );
  assert.deepEqual(addon.vendor.vulnerabilities, [vendored]);
  assert.equal(addon.vendor.blocked.length, 1);
});

// NetworkGoneError is not a flaky endpoint, it is the run having no network at
// all - which stops the review rather than quietly reporting a clean tree.
test("auditLockedPackages: NetworkGoneError propagates from both endpoints", async () => {
  const fromBatch = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("x", "1.0.0")] })
  );
  const batchNet = seededNet({
    osv: { batch: { "x@1.0.0": seeded(GONE) } },
  });
  await assert.rejects(
    () => verifyScaDependencies(fromBatch, batchNet),
    NetworkGoneError
  );

  const fromHydrate = addonWith(
    { "package.json": "{}" },
    store({ lockPackages: [locked("x", "1.0.0")] })
  );
  const hydrateNet = seededNet({
    osv: {
      batch: { "x@1.0.0": { vulns: [{ id: "GHSA-x" }] } },
      advisories: { "GHSA-x": seeded(GONE) },
    },
  });
  await assert.rejects(
    () => verifyScaDependencies(fromHydrate, hydrateNet),
    NetworkGoneError
  );
});

// A banned version three levels down is refused like a declared one: it is installed, and
// the policy is about what the build pulls in, whoever chose it. An unadvised one is
// recorded and still audited.
test("auditLockedPackages: a transitive banned version is refused", async () => {
  const addon = addonWith(
    { "package-lock.json": "{}" },
    store({
      lockPackages: [locked("angular", "1.5.0"), locked("jquery", "1.7.1")],
    })
  );
  const blocks = parseLibraryBlocks(
    `- name: jquery\n  banned_below: "3.0.0"\n  reason: "old jquery"\n` +
      `- name: angular\n  unadvised_below: "1.6.0"\n  reason: "old angular"`
  );
  const { net, sent } = observed(
    seededNet({ osv: { batch: { "angular@1.5.0": { vulns: [] } } } })
  );
  await verifyScaDependencies(addon, net, blocks);
  assert.deepEqual(
    addon.vendor.blocked.map((b) => [b.name, b.status, b.token]),
    [
      ["angular", "unadvised", "node_modules/angular"],
      ["jquery", "banned", "node_modules/jquery"],
    ]
  );
  assert.deepEqual(
    batches(sent)[0].queries.map((q) => q.package.name),
    ["angular"]
  );
});

// Nothing to audit must cost nothing: an XPI review, and every submission with
// no committed lock, must not reach the endpoint at all.
test("auditLockedPackages: an empty tree sends no request", async () => {
  const addon = addonWith({ "package.json": "{}" }, store());
  const { net, sent } = observed(seededNet());
  await verifyScaDependencies(addon, net);
  assert.deepEqual(batches(sent), []);
});

// ---- the real transport's reading of a body ----

// A JSON answer that cannot be read is no answer: handed back as nothing, it would reach
// every caller as a value (no advisories, nothing published). A source over the cap is a
// verdict on what the submission names, and arrives as one - read only up to the cap, so
// a huge archive is refused by its size, not by how long it takes to arrive. Each body is
// the host's response seeded in the cache entry of its request, read by defaultNet.
test("defaultNet: a non-JSON or oversized JSON body is no answer, but an oversized source is a verdict", async () => {
  // No content-length: the cap has to be found while reading.
  const big = "a".repeat(VENDOR_FETCH_MAX_BYTES + 1024 * 1024);
  const oversized = seeded({
    status: 200,
    headers: { "content-type": "application/octet-stream" },
    body: big,
  });
  const source = "https://unpkg.com/some-package@1.0.0/dist/some-package.js";
  const net = seededNet({
    popularity: {
      npm: {
        maintenance: seeded({
          status: 200,
          headers: { "content-type": "text/html" },
          body: "<html>maintenance</html>",
        }),
        huge: oversized,
      },
    },
    sources: { bytes: { [source]: oversized } },
  });
  await assert.rejects(
    net.fetchJson(`${VENDOR_NPM_DOWNLOADS_API}maintenance`),
    (err) => err instanceof NoAnswerError && err.message.includes("not JSON")
  );
  await assert.rejects(
    net.fetchJson(`${VENDOR_NPM_DOWNLOADS_API}huge`),
    (err) => err instanceof NoAnswerError && err.message.includes("size cap")
  );
  await assert.rejects(
    net.fetchBytes(source),
    (err) => !(err instanceof NoAnswerError) && /size cap/.test(err.message)
  );
});
