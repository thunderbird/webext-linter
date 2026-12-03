// --llm-auto-review of a submission folder the ATN review collector wrote: what its
// `info.json` says about the listing settles the listing checks where a fact alone decides
// them. The agent judges the rest from the saved files, in the folder its prompts name
// (LISTING_ROOT): no case names that folder or its files, so nothing the collector saved
// reaches the developer (src/addon/listing.js, the listing checks in assets/registry.yaml).
// Where no listing is read, the listing checks do not run, and their manual-checks twins put
// each question to the reviewer.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { loadRegistry } from "../../src/checks/registry.js";
import {
  ROOT,
  OFFLINE_FLAGS,
  run,
  reviewFile,
  workOfReviewFile,
} from "../cli-run.js";

/**
 * A submission folder: the clean fixture packed as its .xpi, with the collector's files.
 * @param {object} info  Merged into a complete `listing/info.json` about version 1.0.
 * @param {object} [manifest]  Merged into the fixture's manifest.json.
 * @returns {string}
 */
function submission(info, manifest = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wxl-listing-cli-"));
  const zip = new AdmZip();
  zip.addLocalFolder(path.join(ROOT, "tests", "addons", "clean"));
  const json = JSON.parse(
    fs.readFileSync(
      path.join(ROOT, "tests", "addons", "clean", "manifest.json"),
      "utf8"
    )
  );
  zip.updateFile(
    "manifest.json",
    Buffer.from(JSON.stringify({ ...json, ...manifest }, null, 2))
  );
  zip.writeZip(path.join(dir, "clean-1.0-tb.xpi"));
  const listing = path.join(dir, "listing");
  fs.mkdirSync(path.join(listing, "locales"), { recursive: true });
  fs.writeFileSync(
    path.join(listing, "info.json"),
    JSON.stringify({
      formatVersion: 1,
      complete: true,
      slug: "clean",
      reviewUrl: "https://addons.thunderbird.net/en-US/reviewers/review/clean",
      version: "1.0",
      requiresPayment: true,
      privacyPolicy: false,
      listingLanguages: ["de"],
      screenshotCount: 2,
      files: {
        icon: "saved",
        privacyPolicy: "none",
        listings: { "en-us": "saved" },
      },
      ...info,
    })
  );
  fs.writeFileSync(path.join(listing, "locales", "en-us.html"), "<p>Clean</p>");
  fs.copyFileSync(
    path.join(ROOT, "tests", "addons", "clean", "icon.png"),
    path.join(listing, "icon.png")
  );
  return dir;
}

/**
 * Drive the review to its close, answering every entry: `ask` where it is offered, the
 * claim upheld in verify, "Clear" for a question.
 * @param {string} dir
 * @returns {{entries: object[], prompts: string[], closing: string}}  Every entry handed out,
 *   every prompt printed before the closing one, and the closing prompt.
 */
function drive(dir) {
  let out = run([
    "--llm-auto-review",
    dir,
    "--llm-skip-summary",
    "--llm-skip-sweep",
    ...OFFLINE_FLAGS,
  ]);
  assert.equal(out.code, 0, out.stderr);
  const file = reviewFile(out.stdout);
  const entries = [];
  const prompts = [];
  while (/^\s+webext-linter --llm-handback /m.test(out.stdout)) {
    prompts.push(out.stdout);
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    entries.push(...doc.entries);
    doc.entries = doc.entries.map((e) => {
      const labels = (e.answers ?? []).map((a) => a.label);
      return {
        ...e,
        answer: labels.includes("ask")
          ? "ask"
          : labels.includes("reported")
            ? "reported"
            : "Clear",
      };
    });
    fs.writeFileSync(file, JSON.stringify(doc, null, 1));
    out = run(["--llm-handback", workOfReviewFile(file)]);
    assert.equal(out.code === 2, false, out.stdout);
  }
  return {
    entries,
    prompts,
    closing: out.stdout,
    work: workOfReviewFile(file),
  };
}

/** The ids of the listing checks' manual-checks twins. */
const LISTING_TWINS = [
  "missing-english-atn-localization-manual",
  "missing-atn-description-manual",
  "missing-payment-disclosure-manual",
  "icon-trademark-imitation-manual",
  "unacceptable-listing-content-manual",
  "suitability-for-listing-manual",
];

/** Whether the review put the manual-checks entry `id` to the reviewer. */
const asked = (entries, id) => {
  const base = `${loadRegistry().refBase(id)}.`;
  return entries.some((e) => String(e.index).startsWith(base));
};

test("the collector's listing settles a fact and leaves the rest to the agent, naming nothing", () => {
  const dir = submission({});
  const { entries, prompts, closing, work } = drive(dir);
  const cases = (id) => entries.filter((e) => e.ruleId === id);

  // Facts: no English language is reported, the payment flag is on - neither is asked.
  assert.deepEqual(cases("missing-english-atn-localization"), []);
  assert.deepEqual(cases("missing-payment-disclosure"), []);
  // Judged by the agent from the folder its prompt names, which no case names.
  for (const id of [
    "missing-atn-description",
    "icon-trademark-imitation",
    "unacceptable-listing-content",
  ]) {
    assert.ok(cases(id).length > 0, id);
  }
  // The audience is the agent's to judge too, from the code and the listing, with all three
  // answers.
  const suitability = cases("suitability-for-listing");
  assert.equal(suitability.length, 1);
  assert.deepEqual(suitability[0].answers.map((a) => a.label).sort(), [
    "ask",
    "cleared",
    "reported",
  ]);
  // No case names the listing folder or its files. A case with no location still names the
  // review's own work folder, as its root, which is no file of the collector's.
  const listingFolder = path.join(dir, "listing");
  for (const entry of entries) {
    assert.equal(
      JSON.stringify(entry).includes(listingFolder),
      false,
      entry.ruleId
    );
  }
  // The prompt that settles them names the listing folder, beside SCHEMA.
  const settle = prompts.find((p) => /Settle each entry yourself/.test(p));
  assert.ok(settle, "a settle prompt went out");
  assert.ok(
    settle
      .split("\n")
      .some(
        (l) =>
          l.trim() === `LISTING_ROOT ${path.join(dir, "listing")}${path.sep}`
      ),
    settle
  );
  // A listing was read, so no twin puts a listing question to the reviewer.
  const registry = loadRegistry();
  for (const twin of LISTING_TWINS) {
    const base = `${registry.refBase(twin)}.`;
    assert.equal(
      entries.some((e) => String(e.index).startsWith(base)),
      false,
      twin
    );
  }

  // The report says where the listing was read from, and reports the fact.
  assert.match(closing, /LISTING_ROOT/);
  // The block before the ask section names the add-on's review page as its last row, and
  // the Final Review Details of the close does not.
  const atnRow =
    "* ATN_URL: [https://addons.thunderbird.net/en-US/reviewers/review/clean](https://addons.thunderbird.net/en-US/reviewers/review/clean)";
  assert.ok(
    prompts.some((p) => p.includes(atnRow)),
    "a block before the close names the page"
  );
  assert.equal(closing.includes(atnRow), false, closing);
  // The close ends on the add-on's review page, where the reviewer goes on.
  assert.match(
    closing,
    /Finalize the review on addons\.thunderbird\.net:\n\s*\[https:\/\/addons\.thunderbird\.net\/en-US\/reviewers\/review\/clean\]\(https:\/\/addons\.thunderbird\.net\/en-US\/reviewers\/review\/clean\)\n/
  );
  // review.md is the text the developer is sent: the finding, and nothing of what the
  // collector saved.
  const sent = fs.readFileSync(path.join(work, "review.md"), "utf8");
  assert.match(sent, /should also have an English localization/);
  assert.equal(sent.includes(dir), false);
  assert.doesNotMatch(sent, /LISTING_ROOT|listing was not given|info\.json/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A listing the site showed to have no icon of its own has nothing to imitate.
test("a listing with no icon of its own raises no icon case", () => {
  const dir = submission({
    files: { icon: "none", privacyPolicy: "none", listings: {} },
  });
  const { entries } = drive(dir);
  assert.equal(
    entries.some((e) => e.ruleId === "icon-trademark-imitation"),
    false
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

// An info.json about another version answers nothing, as in a review given no listing at
// all: no listing check runs, no prompt names a LISTING_ROOT, and the manual-checks twins put
// each listing question to the reviewer.
test("an info.json about another version is not read", () => {
  const dir = submission({ version: "2.0" });
  const { entries, prompts, closing } = drive(dir);
  for (const id of [
    "missing-english-atn-localization",
    "missing-atn-description",
    "missing-payment-disclosure",
    "icon-trademark-imitation",
    "unacceptable-listing-content",
  ]) {
    assert.equal(
      entries.some((e) => e.ruleId === id),
      false,
      id
    );
  }
  for (const twin of LISTING_TWINS) {
    assert.ok(asked(entries, twin), twin);
  }
  for (const prompt of prompts) {
    assert.doesNotMatch(prompt, /LISTING_ROOT/);
  }
  assert.doesNotMatch(closing, /LISTING_ROOT/);
  assert.doesNotMatch(closing, /Finalize the review on/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// The payment question splits on whether the listing records its flag: off, the agent judges
// the code. Not recorded, the agent has nothing to act on, and the twin asks the reviewer.
test("the payment question goes to the agent only where the listing records its flag", () => {
  const off = submission({ requiresPayment: false });
  const offRun = drive(off);
  // The agent judges the code, so the case names the reviewed artifact and its entry carries
  // the root of that code.
  const payment = offRun.entries.find(
    (e) => e.ruleId === "missing-payment-disclosure"
  );
  assert.ok(payment);
  assert.equal(typeof payment.root, "string");
  assert.ok(fs.existsSync(payment.root), payment.root);
  assert.equal(
    asked(offRun.entries, "missing-payment-disclosure-manual"),
    false
  );
  fs.rmSync(off, { recursive: true, force: true });

  const unknown = submission({ requiresPayment: null });
  const unknownRun = drive(unknown);
  assert.equal(
    unknownRun.entries.some((e) => e.ruleId === "missing-payment-disclosure"),
    false
  );
  assert.ok(asked(unknownRun.entries, "missing-payment-disclosure-manual"));
  fs.rmSync(unknown, { recursive: true, force: true });
});

// A listing with no screenshot is not reported by a fact: the agent judges its text with the
// count, so a good description passes without screenshots.
test("a listing with no screenshot goes to the agent, not reported by a fact", () => {
  const dir = submission({ screenshotCount: 0 });
  const { entries } = drive(dir);
  const cases = entries.filter((e) => e.ruleId === "missing-atn-description");
  assert.equal(cases.length, 1);
  assert.ok(cases[0].answers.some((a) => a.label === "reported"));
  assert.ok(cases[0].answers.some((a) => a.label === "cleared"));
  fs.rmSync(dir, { recursive: true, force: true });
});

// A listing that says the submission is a theme has its description judged by the theme's
// own check, which never asks for screenshots: a theme's listing cannot have any.
test("a theme's description is judged by its own check, never for screenshots", () => {
  const dir = submission({ type: "Theme", screenshotCount: 0 });
  const { entries, work } = drive(dir);
  assert.ok(entries.some((e) => e.ruleId === "missing-atn-theme-description"));
  assert.equal(
    entries.some((e) => e.ruleId === "missing-atn-description"),
    false
  );
  const report = fs.readFileSync(path.join(work, "review.md"), "utf8");
  assert.doesNotMatch(report, /should also include screenshots/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// The nativeMessaging question goes to the agent where a listing was read: it judges the
// listing in the folder its prompt names. Where none was, its manual-checks twin asks the
// reviewer instead.
test("the native messaging question goes to the agent with a listing, to the reviewer without", () => {
  const permissions = [
    "messagesRead",
    "accountsRead",
    "messagesMove",
    "nativeMessaging",
  ];
  for (const [info, listing] of [
    [{}, true],
    [{ version: "2.0" }, false],
  ]) {
    const dir = submission(info, { permissions });
    const { entries } = drive(dir);
    const cases = entries.filter((e) => e.ruleId === "native-messaging");
    if (listing) {
      assert.equal(cases.length, 1);
      assert.deepEqual(cases[0].answers.map((a) => a.label).sort(), [
        "ask",
        "cleared",
        "reported",
      ]);
    } else {
      assert.deepEqual(cases, []);
    }
    assert.equal(asked(entries, "native-messaging-manual"), !listing);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
