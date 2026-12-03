// Unit tests for the text / JSON report renderers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { REVIEW_MODE } from "../../src/lib/enum.js";
import { ARTIFACT_XPI } from "../../src/lib/artifacts.js";

import {
  formatText,
  loopPromptLines,
  formatJson,
  headerLines,
  schemaLines,
  detailLinkLines,
  detailRows,
  locusLabeler,
  locationLine,
  issuesBodyLines,
  scaPromptLines,
} from "../../src/report/format.js";
import { withoutColor } from "../../src/util/color.js";
import { orderReview, hasLocus } from "../../src/report/order.js";
import { renderManualItems } from "../../src/report/responses.js";
import {
  assertChoices,
  assertEarlyExit,
  assertEntries,
  assertRequiredSections,
  assertScaPrompt,
  loadRegistry,
} from "../../src/checks/registry.js";
import { MAX_HINT, PROMPT_SKIPS, resultShape } from "../../src/config.js";
import {
  dropUnpairedNotices,
  resolveHolds,
  hasErrors,
  SEVERITY,
  VERDICT_KEYS,
} from "../../src/report/finding.js";

function review() {
  return {
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      // The tree a sweep sends its reader into, so the section can name a folder.
      xpiRoot: "/x/work/xpi/",
      reviewed: false,
      manualReview: [
        {
          title: "Source Archive required",
          instructions: "Confirm sources were uploaded and rebuild matches.",
        },
      ],
    },
  };
}

// Manual review splits into three sections in order - Extended Code Review (an
// escalation a reviewer settles by reading the code), Extended Manual Review (one
// needing a person to act or to own the decision), then Standard (the always-by-hand
// manual-checks) - each with its "continue manual review" intro and enumerated
// "N) title: instructions" entries.
// Production asks the SHAPE first (registry-schema.js, via assertEntries) and then the one
// rule a shape cannot ask - whether a step's `run:` names something this prompt evaluates.
const checkScaPrompt = (registry) => {
  assertEntries(registry, "t.yaml");
  assertScaPrompt(registry, "t.yaml");
};

test("manual review splits into code, manual, then standard sections", () => {
  const r = {
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [
        {
          title: "Source Archive required",
          instructions: "Confirm sources were uploaded and rebuild matches.",
          file: "x.js",
          loc: { line: 1 },
          item: null,
          listItem: false,
          extended: true,
        },
        {
          title: "Build process review",
          instructions: "Reproduce the build by hand.",
          extended: true,
          section: "manual-review",
        },
        {
          title: "Check the submission for spam",
          instructions: "Inspect it.",
          extended: false,
        },
      ],
    },
  };
  const out = formatText(r);
  const code = out.indexOf("── Extended Code Review ──");
  const ext = out.indexOf("── Extended Manual Review ──");
  const std = out.indexOf("── Standard Manual Review ──");
  assert.ok(code !== -1 && ext !== -1 && std !== -1);
  assert.ok(code < ext && ext < std); // code, then manual, then standard
  // A blank line sits between each header and its "Continue ..." intro.
  assert.match(out, /── Extended Code Review ──\n\nContinue manual review/);
  assert.match(out, /── Extended Manual Review ──\n\nContinue manual review/);
  assert.match(out, /── Standard Manual Review ──\n\nContinue manual review/);
  // The code-settleable escalation (with its locus) first, the one a person must own
  // second, the always-by-hand checklist item last.
  assert.match(
    out.slice(code, ext),
    /1\) Source Archive required: Confirm sources were uploaded and rebuild matches\./
  );
  assert.match(out.slice(code, ext), /\n - x\.js:1/);
  assert.match(
    out.slice(ext, std),
    /1\) Build process review: Reproduce the build by hand\./
  );
  assert.match(
    out.slice(std),
    /1\) Check the submission for spam: Inspect it\./
  );
});

// Manual review uses the Issues grouping: items sharing a "Title: instructions"
// body collapse into one entry, each locus listed beneath as "- file:line". A
// standalone reminder (no locus) renders as the wrapped body alone.
test("Manual review groups by message and lists each item's locus", () => {
  const exfil = (file, line) => ({
    title: "User-data exfiltration",
    instructions: "Confirm opt-in.",
    file,
    loc: { line },
    item: null,
    listItem: false,
    extended: true,
  });
  const r = {
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [
        exfil("bg.js", 80),
        exfil("lib/x.js", 12),
        {
          title: "Check the submission for spam",
          instructions: "Inspect it.",
          extended: false,
        },
      ],
    },
  };
  const out = formatText(r);
  const extended = out
    .split("── Extended Code Review ──")[1]
    .split("── Standard Manual Review ──")[0];
  const standard = out.split("── Standard Manual Review ──")[1];
  // The two exfiltration items (Extended) collapse into ONE entry with both loci.
  assert.equal(
    extended.match(/User-data exfiltration: Confirm opt-in\./g).length,
    1
  );
  assert.match(extended, /\n - bg\.js:80\n - lib\/x\.js:12/);
  // The standalone reminder is its own entry (Standard) with no locus line.
  assert.match(standard, /Check the submission for spam: Inspect it\./);
  assert.ok(!out.includes("(add-on)"));
});

// A manual entry's developer response prints under the instructions and above
// the locus list, flush-left at column 0 and verbatim (its own line breaks kept).
// An entry without a response is unchanged (no extra line).
test("Manual review prints the response between instructions and the locus list", () => {
  const r = {
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [
        {
          title: "Needs a privacy policy",
          instructions: "Confirm a policy exists.",
          response: "Please add a privacy policy.\nSee [1].",
          file: "bg.js",
          loc: { line: 4 },
          item: null,
          listItem: false,
          extended: true,
        },
        {
          title: "Forked add-on",
          instructions: "Check for a fork.",
          extended: true,
        },
      ],
    },
  };
  const manual = formatText(r).split("── Extended Code Review ──")[1];
  // Response: after the instructions, before the locus, flush-left, verbatim.
  assert.match(
    manual,
    /Needs a privacy policy: Confirm a policy exists\.\nSuggested response: Please add a privacy policy\.\nSee \[1\]\.\n - bg\.js:4/
  );
  // The entry with no response carries no extra line.
  assert.match(manual, /Forked add-on: Check for a fork\./);
  assert.ok(!manual.includes("undefined"));
});

// What a reviewer actually reads for a manual-review item, end to end from the real
// registry: the manual-review wording, the site and the release it was matched against on
// the locus line, and NO "Suggested response:" - the entry's response is the wording
// for rejecting this rule, and these cases are not a rejection anyone has made.
test("a manual-review item renders with its own wording and its response", () => {
  const registry = loadRegistry();
  const [item] = renderManualItems(
    [
      {
        ruleId: "vendored-remote-resources",
        item: "https://fonts.example/f.css",
        hint: "https://cdn.example/x@1.0.0/x.css",
        file: "lib/x.css",
        loc: { line: 1 },
        section: "manual-review",
      },
    ],
    registry
  );
  const out = formatText({
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [{ ...item, extended: true }],
    },
  });
  const manual = out.split("── Extended Manual Review ──")[1];
  assert.match(manual, /matches a published file of the upstream release/);
  // The suggested response rides along: if the reviewer settles the case against the
  // add-on, that is the text the developer receives.
  assert.match(manual, /Suggested response: /);
  // Both URLs survive whole onto the locus line - the site being judged, then the
  // release it was matched against.
  assert.match(
    manual,
    / - lib\/x\.css:1 - https:\/\/fonts\.example\/f\.css - https:\/\/cdn\.example\/x@1\.0\.0\/x\.css/
  );
});

// A to-do item asks a reviewer to settle a case, and the answer has weight: the band a
// reported case lands in is printed above the response that would be sent. It comes from
// the owning entry's registry severity, never from the reviewer, so it is the same band a
// deterministic finding would have carried. All three sections work this way - an
// escalation and a by-hand manual-checks reminder are one kind of item with two origins.
test("an escalation prints the verdict a reported case carries", () => {
  const registry = loadRegistry();
  const items = renderManualItems(
    [
      // error + code-review
      { ruleId: "data-exfiltration", file: "a.js", loc: { line: 1 } },
      // warning + code-review
      { ruleId: "unused-permission", item: "compose", file: "manifest.json" },
      // hold-or-error + manual-review, suggested as the hold it is on its own
      {
        ruleId: "native-messaging",
        file: "manifest.json",
        section: "manual-review",
      },
    ],
    registry
  );
  assert.deepEqual(
    items.map((i) => i.verdict),
    ["error", "warning", "hold"]
  );

  const out = formatText({
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [
        ...items.map((i) => ({ ...i, extended: true })),
        ...registry.manualChecks().map((m) => ({ ...m, extended: false })),
      ],
    },
  });
  const extended = out.split("── Extended Code Review ──")[1];
  assert.match(extended, /Suggested verdict: error\nSuggested response: /);
  assert.match(extended, /Suggested verdict: warning\nSuggested response: /);
  // A hold-or-error case is suggested as the hold it is on its own, not as the error it
  // would become beside a real one.
  const manualSection = out.split("── Extended Manual Review ──")[1];
  assert.match(
    manualSection.split("── Standard")[0],
    /Suggested verdict: hold\nSuggested response: /
  );
  // The by-hand reminders carry both, from their own registry entries.
  const standard = out.split("── Standard Manual Review ──")[1];
  assert.match(standard, /Suggested verdict: error\nSuggested response: /);
  assert.match(standard, /Suggested verdict: hold\nSuggested response: /);
});

// One sweep: the shared method, then the bare items it asks about.
const SWEEP = {
  items: [
    {
      // The number this sweep is known by everywhere - what the page prints beside it
      // and what its agent is asked about (src/report/sweep-files.js). Not a counter
      // over this list: the report and the request have to agree on it.
      label: 1,
      check: "data-exfiltration",
      artifact: ARTIFACT_XPI,
      title: "User-data exfiltration",
      severity: "error",
      instruction: "Read the add-on for other ways data reaches a remote host.",
    },
  ],
};

// JSON render drops manualReview entirely - both the meta key and the item
// title are absent - since automated consumers should not see manual steps.
test("JSON output omits manual-review items (ATN auto-verification)", () => {
  const json = JSON.parse(formatJson(review()));
  assert.equal(json.meta.manualReview, undefined);
  assert.ok(!formatJson(review()).includes("Source Archive required"));
});

// The source folders as the machine output names them: the copy of the submitted source, the
// rescued copy only where the review read one, and the folders inside it. Which tree the review
// read shows as `rescued` being there, never as a key of its own.
test("JSON output names the source copy, and the rescued copy only after a rescue", () => {
  const folders = (scaFolders) =>
    JSON.parse(
      formatJson({ ...review(), meta: { ...review().meta, scaFolders } })
    ).meta.scaFolders;
  assert.deepEqual(
    folders({ source: "/w/sca", used: "/w/sca", packageRoot: "/w/sca/pkg" }),
    { source: "/w/sca", packageRoot: "/w/sca/pkg" }
  );
  assert.deepEqual(
    folders({
      source: "/w/sca",
      used: "/w/rescued",
      packageRoot: "/w/rescued/pkg",
      experiments: "/w/rescued/exp",
    }),
    {
      source: "/w/sca",
      rescued: "/w/rescued",
      packageRoot: "/w/rescued/pkg",
      experiments: "/w/rescued/exp",
    }
  );
});

// A format character or line separator in a JSON value is escaped, losslessly: the document
// carries no raw character a terminal acts on, and a consumer still reads the exact value.
// Shown on a nested meta value, which the per-field guards leave as it is.
test("JSON output escapes format characters and line separators", () => {
  const r = review();
  r.meta.nested = { name: "a\u202Eb\u2028c\u{E0001}d" };
  const text = formatJson(r);
  assert.ok(
    !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(text),
    "a raw format character survived"
  );
  assert.ok(text.includes("a\\u202Eb\\u2028c\\uDB40\\uDC01d"));
  assert.equal(JSON.parse(text).meta.nested.name, r.meta.nested.name);
});

// The pre-sweep list is an INSTRUCTION to a reader, not a statement about the add-on, so
// it says nothing this document is for - and the document is an upload filter ATN can
// auto-reject against. What a sweep FINDS does reach here, as a finding of the check that
// owns it. The asking never does.
test("JSON output omits the pre-sweep list (ATN auto-verification)", () => {
  const r = review();
  r.meta.preSweep = SWEEP;
  const json = JSON.parse(formatJson(r));
  assert.equal(json.meta.preSweep, undefined);
  assert.ok(!formatJson(r).includes("other ways data reaches"));
});

// Printed whether or not any check found something - a check that found nothing is
// exactly the one whose blind spot is worth reading - and absent entirely when no check
// that ran declares an instruction, so an ordinary review is unchanged.
test("the Standard Code Review section is one sweep, listing checks not cases", () => {
  const r = review();
  assert.ok(
    !formatText(r).includes("── Standard Code Review ──"),
    "absent when there is no sweep"
  );

  r.meta.preSweep = SWEEP;
  const out = formatText(r);
  assert.match(out, /── Standard Code Review ──/);
  // The same lead every by-hand list carries: what is listed differs, what the reader
  // does with it does not.
  assert.match(
    out.replace(/\s+/g, " "),
    /Continue manual review for the following checks:/
  );
  // "N) title: body", like a manual-review entry. The check id and its band are fields
  // of the item file, not prose - a reader of the page has the title instead.
  assert.match(out, /1\) User-data exfiltration: /);
  assert.ok(
    !out.includes("[data-exfiltration, error]"),
    "the rendered line does not repeat the check id or its band"
  );
  // Collapsed first: the item is re-wrapped to the report's width, so any phrase in it
  // can straddle a line break the next wording change happens to move.
  assert.match(
    out.replace(/\s+/g, " "),
    /Read the add-on for other ways data reaches a remote host/
  );
  // It sits with the other section carried by every submission, and before it.
  assert.ok(
    out.indexOf("── Standard Code Review ──") <
      out.indexOf("── Standard Manual Review ──"),
    "the two standard sections read as a pair, code before manual"
  );
});

// The report keeps issues (findings) and manual-review items in separate lists:
// a manual item shows under Manual review (title: instructions), an issue under
// Issues, and JSON carries the issue but drops the manual list.
// The locus line joins path, surfaced subject and detail with " - ", and DROPS a segment
// equal to one already on it. A check whose subject is its own locus repeats the path
// otherwise: untrusted-library falls back to the file when no library name was
// identified, which rendered "lib/x.js - lib/x.js - <source>". Dropped for PRINTING only
// - the finding still records both fields, so the JSON report is unaffected.
test("a locus segment that repeats another is not printed, but is still recorded", () => {
  const locus = (f) => {
    const r = review();
    r.meta.reviewed = true;
    r.findings = [
      {
        ruleId: "untrusted-library",
        severity: "info",
        message: "m",
        loc: null,
        ...f,
      },
    ];
    const line = formatText(r)
      .split("\n")
      .find((l) => l.startsWith(" - "));
    return { line, json: JSON.parse(formatJson(r)).findings[0] };
  };

  // The subject repeats the path: printed once, recorded twice.
  const same = locus({
    file: "lib/x.js",
    item: "lib/x.js",
    listItem: true,
    hint: "https://cdn.example/x.js",
  });
  assert.equal(same.line, " - lib/x.js - https://cdn.example/x.js");
  assert.equal(same.json.item, "lib/x.js"); // the data is untouched
  assert.equal(same.json.file, "lib/x.js");

  // A subject that ADDS something is kept, and all three segments render.
  const differs = locus({
    file: "lib/x.js",
    item: "x 1.0.0",
    listItem: true,
    hint: "https://cdn.example/x.js",
  });
  assert.equal(
    differs.line,
    " - lib/x.js - x 1.0.0 - https://cdn.example/x.js"
  );

  // The same guard covers a hint that repeats the subject, or the path.
  assert.equal(
    locus({ file: "lib/x.js", item: "dup", listItem: true, hint: "dup" }).line,
    " - lib/x.js - dup"
  );
  assert.equal(
    locus({ file: "lib/x.js", item: null, hint: "lib/x.js" }).line,
    " - lib/x.js"
  );

  // With no path, whichever of subject/detail exists leads - hasLocus guarantees one
  // does, so there is no placeholder to stand in.
  assert.equal(
    locus({ file: null, item: "storage", listItem: true, hint: "why" }).line,
    " - storage - why"
  );
  assert.equal(locus({ file: null, item: null, hint: "why" }).line, " - why");
});

test("issues render under Issues/JSON, manual items under Manual review", () => {
  const r = {
    findings: [
      {
        ruleId: "eval-usage",
        severity: "error",
        message: "eval used",
        file: "bg.js",
        loc: { line: 2 },
        item: null,
        hint: null,
      },
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [
        {
          title: "old.js",
          instructions: "old.js may be loaded dynamically - confirm by hand.",
          extended: true,
        },
      ],
    },
  };
  const out = formatText(r);
  assert.match(out, /old\.js: old\.js may be loaded dynamically/); // Manual review
  const issuesSection = out
    .split("── Found Issues ──")[1]
    .split("── Extended Code Review ──")[0];
  assert.ok(!issuesSection.includes("old.js")); // not in Issues
  // Message first, then the "- file:line" location beneath it.
  assert.match(issuesSection, /1\) eval used/);
  assert.match(issuesSection, /\n - bg\.js:2/);
  assert.match(
    out,
    /1 error\(s\), 0 hold, 0 warning\(s\), 0 info,\n1 extended code review item\(s\), 0 extended manual review item\(s\),\n0 standard code review item\(s\), 0 standard manual review item\(s\)/
  );
  const json = JSON.parse(formatJson(r));
  assert.equal(json.findings.length, 1);
  assert.equal(json.findings[0].ruleId, "eval-usage");
  assert.equal(json.meta.manualReview, undefined);
});

// When reviewing with issueHeadings, the Issues section groups findings by
// severity (error, then warning, then info) under each heading, with numbering
// continuous across the groups.
test("Issues are grouped by severity under headings with continuous numbering", () => {
  const mk = (severity, message, file, line) => ({
    ruleId: "r",
    severity,
    message,
    file,
    loc: line != null ? { line } : null,
    item: null,
    responseTitle: null,
    manualReview: false,
  });
  const r = {
    findings: [
      mk("warning", "warn one", "b.js", 2),
      mk("error", "err two", "a.js", 5),
      mk("info", "info one", "c.js", null),
      mk("error", "err one", "a.js", 1),
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
    issueHeadings: {
      error: "ERR HEADING:",
      warning: "WARN HEADING:",
      info: "INFO HEADING:",
    },
  };
  const out = formatText(r);
  // Continuous numbering, errors first (sorted by line within the group), then
  // the warning, then the info. Each distinct message is its own entry, with the
  // location listed beneath it.
  assert.match(out, /1\) err one\n - a\.js:1/);
  assert.match(out, /2\) err two\n - a\.js:5/);
  assert.match(out, /3\) warn one\n - b\.js:2/);
  assert.match(out, /4\) info one\n - c\.js/);
  // Headings appear in severity order, above their group.
  assert.ok(
    out.indexOf("ERR HEADING:") < out.indexOf("WARN HEADING:") &&
      out.indexOf("WARN HEADING:") < out.indexOf("INFO HEADING:")
  );
  assert.ok(out.indexOf("ERR HEADING:") < out.indexOf("1) err one"));
  // A blank line sits between the Summary header and its counts line.
  assert.match(
    out,
    /── Summary ──\n\n2 error\(s\), 0 hold, 1 warning\(s\), 1 info,\n0 extended code review item\(s\), 0 extended manual review item\(s\),\n0 standard code review item\(s\), 0 standard manual review item\(s\)/
  );
});

// Findings that share an identical message collapse to ONE numbered entry, the
// prose shown once with each location listed beneath it. A distinct message is
// its own entry. JSON stays ungrouped (grouping is a text-layout concern).
test("Issues group findings by identical message into one entry", () => {
  const mk = (message, file, line) => ({
    ruleId: "r",
    severity: "warning",
    message,
    file,
    loc: { line },
    item: null,
    hint: null,
  });
  const r = {
    findings: [
      mk("same message", "a.js", 10),
      mk("other message", "b.js", 1),
      mk("same message", "a.js", 20),
      mk("same message", "c.js", 5),
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  };
  const out = formatText(r);
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  // The shared prose appears exactly once, as one entry listing all 3 locations.
  assert.equal(issues.match(/same message/g).length, 1);
  assert.match(
    issues,
    /\d\) same message\n - a\.js:10\n - a\.js:20\n - c\.js:5/
  );
  // The distinct message is its own entry.
  assert.match(issues, /\d\) other message\n - b\.js:1/);
  // JSON is ungrouped: every finding is still present.
  assert.equal(JSON.parse(formatJson(r)).findings.length, 4);
});

// A location line is printed only when there is something to put on it: a file, a
// surfaced item, or a hint. A finding whose subject is the submission as a whole
// (sca-xpi-fully-included-in-archive, manifest-missing) carries none of the three,
// and its message already says everything - so it is listed with no location line
// rather than one naming nothing. A hint with no file still prints, on its own,
// because finding.js promises a hint is ALWAYS shown.
test("Issues print a location line only when it carries something", () => {
  const mk = (extra) => ({
    ruleId: "r",
    severity: "error",
    message: "shared message",
    file: null,
    loc: null,
    item: null,
    hint: null,
    listItem: false,
    ...extra,
  });
  const body = (f) => {
    const out = formatText({
      findings: [f],
      meta: {
        action: "review",
        xpi: "x",
        xpiRoot: "/x/work/xpi/",
        reviewed: true,
      },
    }).split("── Found Issues ──")[1];
    return out.split("\n").filter((l) => l.trim().startsWith("- "));
  };
  // Nothing to say -> no line at all.
  assert.deepEqual(body(mk({})), []);
  // A hint alone still has to reach the reader. It leads the line by itself.
  assert.deepEqual(body(mk({ hint: "added in Thunderbird 137" })), [
    " - added in Thunderbird 137",
  ]);
  // An item the message did not consume is a locus of its own.
  assert.deepEqual(body(mk({ item: "tabs", listItem: true })), [" - tabs"]);
  // An item the message DID consume is not, so that finding has nothing to list.
  assert.deepEqual(body(mk({ item: "tabs", listItem: false })), []);
});

// When the message did not consume {{item}} (listItem), the identifier is shown
// on the location line: "file:line - item", or the bare item when there is no
// file. An item with listItem=false (already in the message) is NOT appended.
test("Issues list the identifier on the location line when listItem is set", () => {
  const mk = (file, line, item, listItem) => ({
    ruleId: "r",
    severity: "error",
    message: "shared message",
    file,
    loc: line != null ? { line } : null,
    item,
    hint: null,
    listItem,
  });
  const r = {
    findings: [
      mk("manifest.json", 13, "frobnicate", true), // file:line - item
      mk(null, null, "name", true), // bare item (no file)
      mk("bg.js", 4, "browser.x", false), // item already in message -> where only
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  };
  const issues = formatText(r).split("── Found Issues ──")[1];
  assert.match(issues, /\n - manifest\.json:13 - frobnicate\n/);
  assert.match(issues, /\n - name\n/);
  assert.match(issues, /\n - bg\.js:4\n/);
  assert.ok(!issues.includes("bg.js:4 - browser.x"));
});

// ---- verdict intros (the Issues-section preamble) ----
// A registry-owned preamble opens the Issues section: `none` is the whole body
// when empty, else `rejected` (any error) / `feedback` (warnings/info only) is
// glued to the FIRST severity heading - one space, no blank line.
const mkFinding = (severity, message, file = "a.js", line = 1) => ({
  ruleId: "r",
  severity,
  message,
  file,
  loc: line != null ? { line } : null,
  item: null,
  hint: null,
});
const withReview = (findings, verdictIntros) => ({
  findings,
  meta: { action: "review", xpi: "x", xpiRoot: "/x/work/xpi/", reviewed: true },
  issueHeadings: { error: "ERR:", warning: "WARN:", info: "INFO:" },
  verdictIntros,
});

// The tally CLOSES the report: it is the last section, so the verdict is the final
// thing a reader sees. Nothing is printed after it.
test("the Summary tally is the report's last section", () => {
  const r = {
    findings: [mkFinding("info", "an info finding", "manifest.json", null)],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: [],
    },
    issueHeadings: { error: "E:", warning: "W:", info: "I:" },
  };
  const out = formatText(r);
  const sections = [...out.matchAll(/── (.+?) ──/g)].map((m) => m[1]);
  assert.equal(sections.at(-1), "Summary");
  assert.match(
    out.slice(out.indexOf("── Summary ──")),
    /^── Summary ──\n\n0 error\(s\), 0 hold, 0 warning\(s\), 1 info,\n[^\n]* item\(s\),\n[^\n]* item\(s\)$/
  );
});

test("empty review shows the registry 'none' intro as the Issues body", () => {
  const out = formatText(withReview([], { none: "NONE-MSG" }));
  assert.match(out, /── Found Issues ──\nNONE-MSG/);
});

test("an error finding glues the 'rejected' intro to the first heading", () => {
  const out = formatText(
    withReview([mkFinding("error", "boom")], {
      rejected: "REJECTED-MSG",
      feedback: "FEEDBACK-MSG",
    })
  );
  assert.match(out, /REJECTED-MSG ERR:/); // glued with one space
  assert.ok(!out.includes("FEEDBACK-MSG"));
});

test("warnings/info only glue the 'feedback' intro to the first heading", () => {
  const out = formatText(
    withReview(
      [mkFinding("warning", "w", "b.js", 2), mkFinding("info", "i", "c.js", 3)],
      { rejected: "REJECTED-MSG", feedback: "FEEDBACK-MSG" }
    )
  );
  assert.match(out, /FEEDBACK-MSG WARN:/);
  assert.ok(!out.includes("REJECTED-MSG"));
});

test("an error among warnings shows only 'rejected', and later headings stay plain", () => {
  const out = formatText(
    withReview(
      [mkFinding("error", "e"), mkFinding("warning", "w", "b.js", 2)],
      {
        rejected: "REJECTED-MSG",
        feedback: "FEEDBACK-MSG",
      }
    )
  );
  assert.match(out, /REJECTED-MSG ERR:/);
  assert.ok(!out.includes("FEEDBACK-MSG"));
  assert.match(out, /\nWARN:/); // warning heading rendered, no intro glued
  assert.ok(out.indexOf("REJECTED-MSG") < out.indexOf("WARN:"));
});

// ---- collapse: subject ----
// An entry whose check declares `collapse: subject` says one thing per SUBJECT: the first
// case of each keeps its line and counts the others onto it, so a host reached from three
// files reads as one line rather than three saying the same thing. Decided in order.js
// beside the cap, because both answer "does this line print".
//
// What it must NOT do is lose a case: every one is still in the sequence and still settled, which
// is what makes the collapse a display decision rather than a review one.
test("collapse:subject prints one line per subject and counts the rest", () => {
  const at = (file, line, item) => ({
    ruleId: "r",
    severity: "warning",
    message: "one subject, several places",
    file,
    loc: { line },
    item,
    hint: null,
    listItem: true,
    collapse: "subject",
  });
  const findings = [
    at("a.js", 1, "host.example.com"),
    at("b.js", 2, "host.example.com"),
    at("c.js", 3, "host.example.com"),
    at("d.js", 4, "other.example.com"),
  ];
  const out = formatText({
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  });
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];

  // Two lines for four cases: the first of each subject, with a count of its siblings.
  assert.match(issues, /^ - a\.js:1 - host\.example\.com \(\+2 elsewhere\)$/m);
  assert.match(issues, /^ - d\.js:4 - other\.example\.com$/m);
  assert.equal((issues.match(/^ - /gm) || []).length, 2);
  assert.ok(
    !issues.includes("b.js"),
    "a folded case prints no line of its own"
  );

  // A folded case is NOT "withheld": that marker speaks for cases past the display cap,
  // and the line above already says how many this one stands for.
  assert.ok(!issues.includes("excluded from this list"));

  // Display only - every case is still counted, still in the sequence, still settleable.
  assert.match(out, /4 warning\(s\)/);
  const ordered = orderReview(findings);
  assert.equal(ordered.length, 4);
  assert.deepEqual(
    ordered.map((x) => x.shown),
    [true, false, false, true]
  );
  assert.deepEqual(
    ordered.map((x) => x.collapsed),
    [2, 0, 0, 0]
  );
});

// Two cases of one subject that differ in their DETAIL say different things, so neither
// stands for the other and both print.
test("collapse:subject keys on the detail as well as the subject", () => {
  const at = (file, item, hint) => ({
    ruleId: "r",
    severity: "warning",
    message: "same host, different detail",
    file,
    loc: { line: 1 },
    item,
    hint,
    listItem: true,
    collapse: "subject",
  });
  const out = formatText({
    findings: [
      at("a.js", "host.example.com", "POST"),
      at("b.js", "host.example.com", "GET"),
      at("c.js", "host.example.com", "POST"),
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  });
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  assert.match(
    issues,
    /^ - a\.js:1 - host\.example\.com - POST \(\+1 elsewhere\)$/m
  );
  assert.match(issues, /^ - b\.js:1 - host\.example\.com - GET$/m);
  assert.equal((issues.match(/^ - /gm) || []).length, 2);
});

// Without the declaration nothing changes: every case keeps its own line.
test("an entry with no collapse declaration lists every case", () => {
  const at = (file) => ({
    ruleId: "r",
    severity: "warning",
    message: "every place listed",
    file,
    loc: { line: 1 },
    item: "host.example.com",
    hint: null,
    listItem: true,
  });
  const out = formatText({
    findings: [at("a.js"), at("b.js"), at("c.js")],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  });
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  assert.equal((issues.match(/^ - /gm) || []).length, 3);
  assert.ok(!issues.includes("elsewhere"));
});

// ---- display cap (MAX_ENTRIES_PER_CATEGORY) ----
// A grouped Issues entry lists at most 25 locations, then one "… and N more,
// excluded from this list" marker. The cap is display only: the summary count
// and JSON still reflect every finding.
test("Issues cap a grouped list at 25 locations with a 'more' marker", () => {
  const findings = Array.from({ length: 30 }, (_, i) => ({
    ruleId: "r",
    severity: "warning",
    message: "many locations",
    file: `f${i}.js`,
    loc: { line: i + 1 },
    item: null,
    hint: null,
  }));
  const r = {
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  };
  const out = formatText(r);
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  // Exactly 25 location lines render, then the marker for the other 5.
  assert.equal((issues.match(/^ - f\d+\.js:/gm) || []).length, 25);
  assert.match(issues, /- … and 5 more, excluded from this list/);
  // Display only: the summary still counts all 30, and JSON carries them all.
  assert.match(out, /30 warning\(s\)/);
  assert.equal(JSON.parse(formatJson(r)).findings.length, 30);
});

// A group at or under the cap renders every location and shows no marker.
test("Issues add no marker for a list of 25 or fewer", () => {
  const findings = Array.from({ length: 25 }, (_, i) => ({
    ruleId: "r",
    severity: "warning",
    message: "exactly at the cap",
    file: `f${i}.js`,
    loc: { line: i + 1 },
    item: null,
    hint: null,
  }));
  const out = formatText({
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  });
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  assert.equal((issues.match(/^ - f\d+\.js:/gm) || []).length, 25);
  assert.ok(!issues.includes("excluded from this list"));
});

// Manual review caps a grouped locus list the same way. The standalone reminder
// (no locus) in the same report is unaffected.
test("Manual review caps a grouped locus list at 25 with a marker", () => {
  const manualReview = Array.from({ length: 30 }, (_, i) => ({
    title: "Unused permissions",
    instructions: "Review whether each is used.",
    file: "manifest.json",
    loc: { line: i + 1 },
    item: `perm${i}`,
    listItem: true,
    extended: true,
  }));
  manualReview.push({
    title: "Spam check",
    instructions: "Inspect it.",
    extended: false,
  });
  const out = formatText({
    findings: [],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview,
    },
  });
  const extended = out
    .split("── Extended Code Review ──")[1]
    .split("── Standard Manual Review ──")[0];
  assert.equal((extended.match(/^ - manifest\.json:/gm) || []).length, 25);
  assert.match(extended, /- … and 5 more, excluded from this list/);
  // The standalone reminder (Standard) is unaffected by the Extended cap.
  const standard = out.split("── Standard Manual Review ──")[1];
  assert.match(standard, /Spam check: Inspect it\./);
});

// SCA review: each finding's file:line is prefixed with the artifact it lives in, read
// off the finding rather than worked out from the check's route - and a legend footer
// closes the Issues section. An XPI review adds neither.
test("SCA review labels file:line by artifact ([XPI]/[SCA]) with a footer", () => {
  const r = {
    mode: REVIEW_MODE.SCA,
    // Each finding carries the artifact it is about, as its holder minted it
    // (src/checks/registry.js runOneCheck). The renderer reads it and works nothing out.
    findings: [
      {
        ruleId: "unused-files",
        severity: "error",
        file: "orphan.js",
        loc: { line: 2 },
        artifact: "XPI",
        message: "Unused file in the built add-on.",
      },
      {
        ruleId: "unknown-api",
        severity: "error",
        file: "app.js",
        loc: { line: 5 },
        artifact: "SCA",
        message: "Unknown API in the source.",
      },
      {
        ruleId: "manifest-unknown-permission",
        severity: "error",
        file: "manifest.json",
        loc: { line: 3 },
        artifact: "XPI",
        message: "Unknown permission.",
      },
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: false,
    },
  };
  const out = formatText(r);
  assert.match(out, /\[XPI\] orphan\.js:2/);
  assert.match(out, /\[SCA\] app\.js:5/);
  assert.match(out, /\[XPI\] manifest\.json:3/);
  // The artifact-label legend footer.
  assert.match(out, /\[XPI\] = source file in the submitted XPI/);
  assert.match(
    out,
    /\[SCA\] = source file in the submitted source code archive/
  );
  // The pre-flight pointer to the tool closes the section in every review.
  assert.match(out, /run an automated review yourself before submitting/);
  assert.match(out, /github\.com\/thunderbird\/webext-linter/);

  // The SAME result in XPI mode carries no artifact labels or legend, but still the
  // pre-flight pointer.
  const xpi = formatText({ ...r, mode: REVIEW_MODE.XPI });
  assert.doesNotMatch(xpi, /\[XPI\]|\[SCA\]/);
  assert.match(xpi, /orphan\.js:2/); // the bare file:line still renders
  assert.match(xpi, /run an automated review yourself/);
});

// Submission text reaches a person through a handful of sinks - a substituted {{slot}}, the
// locus line, the machine-readable report and the live feed. An escape sequence in
// any of them repaints the terminal around the finding, erasing what sits above it.
// displayText guards each sink rather than the hundreds of places a check composes a
// finding, so a check added later inherits it.
//
// `message` is NOT guarded here, and must not be: it is authored registry prose whose
// deliberate line breaks would be collapsed. It is safe by construction instead - no
// check writes it, it only ever comes out of fill(), and fill() cleans every value it
// substitutes (see responses.test.js).
test("control characters from the submission never reach the report", () => {
  const ESC = "\u001B";
  const evil = `${ESC}[2K${ESC}[1A`;
  const r = {
    findings: [
      {
        ruleId: "unused-files",
        severity: "error",
        message: "A file is unused.",
        file: `lib/${evil}x.js`,
        item: `lib/${evil}x.js`,
        listItem: true,
        hint: `taken from https://x/${evil}y.js`,
        loc: { line: 3 },
      },
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: false,
      manualReview: [],
    },
  };
  const text = formatText(r);
  assert.ok(!text.includes(ESC), "no escape survived into the text report");
  // The characters are removed, not the value.
  assert.ok(text.includes("x.js") && text.includes("y.js"));

  const json = formatJson(r);
  assert.ok(!json.includes(ESC), "no escape survived into the JSON report");
  const parsed = JSON.parse(json);
  for (const field of ["file", "item", "hint"]) {
    assert.ok(!parsed.findings[0][field].includes(ESC), field);
  }

  // Every C0 control and every format character, not just the escape.
  for (const ch of [
    "\u0000",
    "\u0008",
    "\u000C",
    "\u202E",
    "\u200B",
    "\u001B",
  ]) {
    const one = {
      ...r,
      findings: [
        { ...r.findings[0], file: `lib/${ch}x.js`, item: null, hint: null },
      ],
    };
    assert.ok(!formatText(one).includes(ch), JSON.stringify(ch));
    assert.ok(!formatJson(one).includes(ch), JSON.stringify(ch));
  }
});

// ---- the one order a review is printed and asked in ----
// The renderer prints orderReview's sequence and the loop asks about it, so the sequence
// has to BE the printed order - not merely resemble it. This asserts that against the
// report itself: every locus line the renderer emits, in order, is what the sequence holds.
// Grouping reorders findings (they collapse by message), the to-do sections follow the
// body groups, and the display cap hides the tail of a long list - all three are ways the
// two could drift, and all three are covered here. The cap bounds the PAGE only: a
// withheld item is still in the sequence, so it is still in the item file and still settleable.
test("the enumeration is exactly the order the report prints", () => {
  const registry = loadRegistry();
  const mk = (ruleId, severity, message, file, line, item) => ({
    ruleId,
    severity,
    message,
    file,
    loc: line == null ? null : { line },
    item: item ?? null,
    listItem: Boolean(item),
    hint: null,
  });
  // Two checks interleaved by file order, so collapsing by message MUST reorder them.
  const findings = [
    mk("a", "error", "A", "a.js", 1),
    mk("b", "error", "B", "b.js", 2),
    mk("a", "error", "A", "c.js", 3),
    mk("c", "info", "C", "d.js", 4),
  ];
  // One long group, past the display cap, plus a reminder that prints no locus at all.
  const manual = [
    ...Array.from({ length: 30 }, (_, i) => ({
      extended: true,
      section: "code-review",
      ruleId: "p",
      title: "P",
      instructions: "inspect",
      file: `f${String(i).padStart(2, "0")}.js`,
      loc: { line: i },
    })),
    { extended: false, title: "Standing", instructions: "do it" },
  ];
  const out = formatText({
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
      manualReview: manual,
    },
    issueHeadings: registry.issueHeadings(),
    verdictIntros: registry.verdictIntros(),
  });
  const printed = out
    .split("\n")
    .filter((l) => l.startsWith(" - "))
    .map((l) => l.slice(3))
    // The "and N more" marker is chrome, not an item - nothing can be said about a
    // locus the report withheld.
    .filter((l) => !l.startsWith("… and "));
  const label = locusLabeler();
  const enumerated = orderReview(findings, manual);
  // The SHOWN items are exactly the printed ones, in the printed order.
  assert.deepEqual(
    enumerated
      .filter((x) => x.shown && hasLocus(x.target))
      .map((x) => locationLine(x.target, label(x.target))),
    printed
  );
  // Every item is in the sequence, including the ones the page had no room for. The
  // item file carries them and a verdict can address them, which is what keeps a reader
  // from settling the items they were handed while the rest pass unexamined.
  assert.equal(enumerated.length, findings.length + manual.length);
  // The collapse really did reorder: c.js is listed second, not third.
  assert.deepEqual(printed.slice(0, 3), ["a.js:1", "c.js:3", "b.js:2"]);
  // The cap really did bite: 30 loci, 25 listed.
  assert.equal(printed.filter((l) => l.startsWith("f")).length, 25);
  // The locus-less reminder is still in the sequence - it IS printed, as an entry with
  // no location line - so a verdict can address it.
  assert.equal(hasLocus(enumerated.at(-1).target), false);
  assert.equal(enumerated.at(-1).kind, "todo");
  // The five the cap withheld are in the sequence, marked unprinted.
  const withheld = enumerated.filter((x) => !x.shown);
  assert.equal(withheld.length, 5);
});

// Why the order is ONE sequence. A finding with no locus joining the entry of findings
// that DO have one contributes no line: an item in the sequence the page never shows,
// which a reader counting the page would miss. Locus status is
// part of the entry key, so such a finding is its own entry and IS printed - as its message
// alone, which is how a whole-add-on finding has always rendered.
test("a locus-less finding is its own entry, so every item is on the page", () => {
  const registry = loadRegistry();
  const f = (message, file) => ({
    ruleId: "r",
    severity: "error",
    message,
    file,
    loc: file ? { line: 1 } : null,
    item: null,
    hint: null,
    listItem: false,
  });
  // Same message, one with a location and one without - the shape that would hide it.
  const findings = [f("A", "a.js"), f("A", null), f("B", "b.js")];
  const out = formatText({
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
    issueHeadings: registry.issueHeadings(),
    verdictIntros: registry.verdictIntros(),
  });
  const issues = out.split("── Found Issues ──")[1];
  // Three entries, not two: the locus-less one is listed in its own right.
  assert.match(issues, /1\) A\n\n2\) A\n - a\.js:1\n\n3\) B\n - b\.js:1/);
  const ordered = orderReview(findings);
  assert.equal(ordered.length, 3);
  // What a reader counts - location lines, plus entries showing none - is what the
  // sequence holds.
  const countable =
    issues.split("\n").filter((l) => l.startsWith(" - ")).length +
    ordered.filter((x) => !hasLocus(x.target)).length;
  assert.equal(countable, ordered.length);
});

// ---- the hold band ----
// A hold blocks the review without rejecting the add-on: the fix is on the ATN listing,
// not in the package, so no rebuild would help. On its own it IS the verdict - its own
// intro, its own heading, and it leads the sections so warning/info follow it.
test("a hold alone opens the section with the hold verdict", () => {
  const registry = loadRegistry();
  const findings = [
    {
      ruleId: "native-messaging",
      severity: "hold",
      message: "NATIVE",
      file: "manifest.json",
    },
    { ruleId: "eval-call", severity: "warning", message: "WARN", file: "b.js" },
  ];
  resolveHolds(findings);
  assert.deepEqual(
    findings.map((f) => f.severity),
    ["hold", "warning"]
  );
  const out = formatText({
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
    issueHeadings: registry.issueHeadings(),
    verdictIntros: registry.verdictIntros(),
  });
  const issues = out.split("── Found Issues ──")[1];
  assert.match(
    issues,
    /Thank you for your contribution\. To continue the review, a few issues still need to be addressed:/
  );
  // Hold leads, warning follows.
  assert.ok(issues.indexOf("NATIVE") < issues.indexOf("WARN"));
  assert.match(out, /0 error\(s\), 1 hold, 1 warning\(s\)/);
  // It is not a rejection, so the run does not fail - a human continues the review.
  assert.equal(hasErrors(findings), false);
});

// With a real error the submission is rejected anyway, so the hold is not the verdict:
// it becomes one more item on the rejection list. Settled ONCE, before anything reads a
// severity, so the heading, the tally and the JSON cannot tell different stories.
test("a hold beside an error becomes an error, everywhere at once", () => {
  const registry = loadRegistry();
  const findings = [
    {
      ruleId: "native-messaging",
      severity: "hold",
      message: "NATIVE",
      file: "manifest.json",
    },
    {
      ruleId: "unused-files",
      severity: "error",
      message: "DEAD",
      file: "b.js",
    },
  ];
  resolveHolds(findings);
  assert.deepEqual(
    findings.map((f) => f.severity),
    ["error", "error"]
  );
  const review = {
    findings,
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
    issueHeadings: registry.issueHeadings(),
    verdictIntros: registry.verdictIntros(),
  };
  const out = formatText(review);
  assert.match(out, /cannot be accepted and hosted/); // the rejected intro
  assert.ok(!out.includes("To continue the review")); // no hold heading
  assert.match(out, /2 error\(s\), 0 hold/); // counted where they are printed
  assert.equal(JSON.parse(formatJson(review)).summary.hold, 0);
});

// ---- a notice kept only beside a finding in its file ----
// The untrusted-library notice explains why a finding is reported against library code, so
// it is kept only where another check's finding, or a case still open, sits in its file of
// the same artifact. Alone it would be the developer's only item, saying nothing.
test("an untrusted-library notice is kept only beside an item in its file", () => {
  const registry = loadRegistry();
  const notice = (artifact = "XPI") => ({
    ruleId: "untrusted-library",
    severity: "info",
    file: "lib/x.js",
    artifact,
  });
  const at = (ruleId, file, artifact = "XPI") => ({ ruleId, file, artifact });
  const kept = (findings, manual = []) => {
    dropUnpairedNotices(findings, manual, registry);
    return findings.map((f) => `${f.ruleId}@${f.artifact}:${f.file}`);
  };
  // Alone: dropped.
  assert.deepEqual(kept([notice()]), []);
  // Another check's finding in its file: kept.
  assert.deepEqual(kept([notice(), at("unsafe-html", "lib/x.js")]), [
    "untrusted-library@XPI:lib/x.js",
    "unsafe-html@XPI:lib/x.js",
  ]);
  // A finding only in another file: dropped, the other finding stays.
  assert.deepEqual(kept([notice(), at("unsafe-html", "main.js")]), [
    "unsafe-html@XPI:main.js",
  ]);
  // The same path in the other artifact: dropped.
  assert.deepEqual(kept([notice(), at("unsafe-html", "lib/x.js", "SCA")]), [
    "unsafe-html@SCA:lib/x.js",
  ]);
  // A case still open in its file: kept.
  assert.deepEqual(kept([notice()], [at("remote-eval", "lib/x.js")]), [
    "untrusted-library@XPI:lib/x.js",
  ]);
  // Another notice of the same check in the same file does not pair it.
  assert.deepEqual(kept([notice(), notice()]), []);
});

// Two checks that both need another finding in their file never keep each other: each waits
// for a finding of a check without the key, or an open case.
test("two notice checks in one file wait for a third finding", () => {
  const registry = loadRegistry();
  // A second check carrying the key, for the length of the test.
  registry.doc["deterministic-phase"].find((e) => e.check === "code-sanity")[
    "needs-other-file-finding"
  ] = true;
  const at = (ruleId) => ({ ruleId, file: "lib/x.js", artifact: "XPI" });
  const kept = (findings, manual = []) => {
    dropUnpairedNotices(findings, manual, registry);
    return findings.map((f) => f.ruleId);
  };
  // The two notices alone: both dropped.
  assert.deepEqual(kept([at("untrusted-library"), at("code-sanity")]), []);
  // With a finding of a check without the key: both kept.
  assert.deepEqual(
    kept([at("untrusted-library"), at("code-sanity"), at("unsafe-html")]),
    ["untrusted-library", "code-sanity", "unsafe-html"]
  );
  // With an open case instead: both kept.
  assert.deepEqual(
    kept([at("untrusted-library"), at("code-sanity")], [at("remote-eval")]),
    ["untrusted-library", "code-sanity"]
  );
});

// The answers a question offers are authored once and asked of every reviewer, so a run
// that cannot read them has no question to ask. Each way the yaml can be wrong refuses by
// name, rather than reaching the reviewer as an answer with no label or no description.
test("the manual review answers come from the registry and are whole", () => {
  const choices = loadRegistry().manualReviewChoices();
  assert.ok(
    choices.length >= 2,
    "a question offers something to choose between"
  );
  for (const c of choices) {
    for (const key of ["label", "verdict", "description"]) {
      assert.equal(typeof c[key], "string");
      assert.ok(c[key].length > 0, key);
    }
  }

  // That the section is there at all, and not empty, is its SHAPE - so the schema answers
  // it (registry-schema.js), and assertChoices is left with the one question a shape
  // cannot ask: whether the verdict names a verb that settles.
  const empty = loadRegistry();
  empty.doc["llm-manual-review-choices"] = [];
  assert.throws(() => assertEntries(empty, "t.yaml"), /authors no answers/);

  // One test per field, because each is a different thing the reviewer loses: the answer
  // they pick, the verdict it settles the item with, and what it means.
  for (const [i, key] of [
    [0, "label"],
    [1, "verdict"],
    [0, "description"],
  ]) {
    const broken = loadRegistry();
    delete broken.doc["llm-manual-review-choices"][i][key];
    assert.throws(
      () => assertEntries(broken, "t.yaml"),
      new RegExp(
        `llm-manual-review-choices entry ${i + 1} .* authors no \\\`${key}\\\``
      ),
      key
    );
  }

  // A verdict is a WORD that has to name one. A misspelling reaches the apply step as no
  // verdict at all, where every branch declines it and the case is dropped with no finding
  // - the reviewer's "Report" silently clearing the very thing they reported. And `ask`
  // moves an item to the phase that asks a person, which is where this answer came from.
  for (const bad of ["cleard", "ask"]) {
    const broken = loadRegistry();
    broken.doc["llm-manual-review-choices"][0].verdict = bad;
    assert.throws(
      () => assertChoices(broken, "t.yaml"),
      /is not a verdict a reviewer's answer can carry/,
      bad
    );
  }

  // A check may word its own answers (`manual-choices`), which its cases offer in place of
  // these: they settle the same two ways, once each, under labels of their own.
  const own = (mutate) => {
    const registry = loadRegistry();
    mutate(
      registry.allEntries().find((e) => e.check === "build-review")[
        "manual-choices"
      ]
    );
    return registry;
  };
  assert.deepEqual(
    loadRegistry()
      .manualReviewChoices("build-review")
      .map((c) => c.verdict),
    ["cleared", "reported"]
  );
  for (const [mutate, refused] of [
    [(c) => (c[1].verdict = "cleared"), /settles with cleared, cleared/],
    [(c) => c.pop(), /settles with cleared - a check's own answers/],
    [(c) => (c[1].label = c[0].label), /offers one label twice/],
    [(c) => (c[0].verdict = "ask"), /is not a verdict a reviewer's answer/],
  ]) {
    assert.throws(() => assertChoices(own(mutate), "t.yaml"), refused);
  }
});

// The report's own authored prose is the one registry text nothing downstream refuses: each
// accessor returns {} or null for anything it cannot read, so a mistyped key prints a
// section with no heading, a report with no preamble, or a finding with no response. It is
// asserted against the vocabularies that INDEX it - a heading per severity, a preamble per
// verdict the report can reach - so a renamed key fails at load rather than in a review.
test("the report's authored prose is required, by the names that index it", () => {
  const bad = (mutate, re) => {
    const registry = loadRegistry();
    mutate(registry.doc);
    assert.throws(() => assertEntries(registry, "t.yaml"), re);
  };
  // One heading per severity the report can group by, one preamble per verdict it can
  // reach: the code indexes these maps by those names, so every one must be authored.
  for (const severity of Object.values(SEVERITY)) {
    bad(
      (doc) => delete doc["issue-headings"][severity],
      new RegExp(`issue-headings authors no \`${severity}\``),
      severity
    );
  }
  for (const key of VERDICT_KEYS) {
    bad(
      (doc) => delete doc["verdict-intros"][key],
      new RegExp(`verdict-intros authors no \`${key}\``),
      key
    );
  }
  // Authored but empty reads as absent, and is refused as absent: a heading of spaces
  // prints the same nothing a missing one does.
  bad((doc) => (doc["issue-headings"].error = "   "), /authors no `error`/);
  // The two closed maps are asserted in both directions: a name no report can look up is
  // dead yaml, and that is how a rename hides - the old key still reads as prose while the
  // new one is missing.
  bad(
    (doc) => (doc["verdict-intros"].someday = "later"),
    /verdict-intros authors `someday`, which no report can reach/
  );
  bad(
    (doc) => (doc["issue-headings"].fatal = "Fatal"),
    /issue-headings authors `fatal`, which no report can reach/
  );
  // A map that is there but unusable is its shape's answer. A map that is GONE is asked
  // once, of a whole registry (assertRequiredSections) - a partial one is a fragment on
  // purpose, so the shape pass says nothing about a section nobody authored.
  bad((doc) => (doc["verdict-intros"] = []), /verdict-intros authors no prose/);
  const gone = loadRegistry();
  delete gone.doc["verdict-intros"];
  assert.throws(
    () => assertRequiredSections(gone.doc, "t.yaml"),
    /the section "verdict-intros" is missing/
  );
  // The shipped registry authors all of it.
  assertEntries(loadRegistry(), "assets/registry.yaml");
});

// The SCA prompt is the whole output of its own flag - no review runs beside it - so a
// missing key there is a run with nothing to print, and it refuses rather than printing
// half an instruction.
test("the build check prompts come from the registry and every part is required", () => {
  const prompt = loadRegistry().llmScaReviewPrompt();
  assert.ok(prompt.intro.length > 0);
  for (const name of [
    "experiment-folder",
    "analyze",
    "decision",
    "build",
    "rescue",
  ]) {
    assert.ok(prompt.steps[name].length > 0, name);
    for (const step of prompt.steps[name]) {
      assert.equal(typeof step.text, "string");
      assert.ok(step.text.length > 0);
      assert.ok(step.when === null || typeof step.when === "object");
    }
  }
  // The Experiment folder is asked for in the experiment-folder prompt alone, where the add-on
  // declares Experiments, before the package root is settled: its own step, and the review
  // file step.
  assert.equal(
    prompt.steps["experiment-folder"].filter((s) => s.when !== null).length,
    2
  );
  assert.equal(prompt.steps.analyze.filter((s) => s.when !== null).length, 0);
  const noIntro = loadRegistry();
  delete noIntro.doc["llm-sca-review-prompt"].intro;
  assert.throws(() => checkScaPrompt(noIntro), /authors no `intro`/);

  const noSteps = loadRegistry();
  noSteps.doc["llm-sca-review-prompt"].rescue = [];
  assert.throws(() => checkScaPrompt(noSteps), /authors no `rescue` steps/);

  const blankStep = loadRegistry();
  blankStep.doc["llm-sca-review-prompt"].analyze = [
    { text: "fine {{flags}}" },
    { text: "" },
  ];
  assert.throws(() => checkScaPrompt(blankStep), /step 2 authors no `text`/);

  // Every prompt prints the command that carries the build check on.
  const noCommand = loadRegistry();
  noCommand.doc["llm-sca-review-prompt"].build = [{ text: "Do it." }];
  assert.throws(
    () => checkScaPrompt(noCommand),
    /`build` carries no \{\{flags\}\}/
  );
  // The condition decides whether the Experiment step prints at all, so a fact this
  // prompt cannot evaluate - a plausible near-miss included - is refused by name rather
  // than leaving the step printed in no run.
  const badMarker = loadRegistry();
  badMarker.doc["llm-sca-review-prompt"].analyze[0].when = "experiment";
  assert.throws(
    () => checkScaPrompt(badMarker),
    /step 1 is conditioned on `experiment`, which this prompt does not know \(expected one of: find-experiment, build-overridden, build-vulnerable\)/
  );

  // And the shared step rule: every prompt is numbered by the renderer.
  const selfNumbered = loadRegistry();
  selfNumbered.doc["llm-sca-review-prompt"].rescue[0].text = "1. Do it.";
  // Named by its prompt and its list, in full.
  assert.throws(
    () => checkScaPrompt(selfNumbered),
    /llm-sca-review-prompt \(t\.yaml\) `rescue` step 1 numbers itself/
  );

  // A step acts on `when` and nothing else, so a retired marker - which reads as plausible
  // and would do nothing - is refused by name, as is a bare fact written as a key.
  const wrongMarker = loadRegistry();
  wrongMarker.doc["llm-sca-review-prompt"].analyze[1].run = "experiments";
  assert.throws(
    () => checkScaPrompt(wrongMarker),
    /step 2 authors `run`, which this prompt cannot act on \(expected `when`\)/
  );
  const typo = loadRegistry();
  typo.doc["llm-sca-review-prompt"].analyze[2].experiments = true;
  assert.throws(() => checkScaPrompt(typo), /step 3 authors `experiments`/);
  // The override question and the build decision each author their answers once each: every
  // answer is read as one of them, the decision's own words of the reviewer apart. The
  // decision offers the rescue for a vulnerable lock and the plain build for a clean one, and
  // building it yourself for either, worded for each (their `when:`).
  assert.deepEqual(
    prompt.buildOverride.values.map((v) => [v.value, v.label, v.when !== null]),
    [
      ["skip", "Skip building", false],
      ["continue", "Continue building", true],
      ["continue-vulnerable", "Continue building", true],
    ]
  );
  assert.deepEqual(
    prompt.buildDecision.values.map((v) => [v.value, v.label]),
    [
      ["rescue", "Let the agent try to rescue and build"],
      ["allow", "Let the agent build"],
      ["manual", "Build it myself"],
      ["skip-vulnerable", "Skip building for the known vulnerabilities"],
    ]
  );
  const asked = (key, mutate) => {
    const r = loadRegistry();
    mutate(r.doc["llm-sca-review-prompt"][key]);
    return r;
  };
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-decision", (d) => (d.values[0].when = "vulnerable"))
      ),
    /value `rescue` is conditioned on `vulnerable`, which this prompt does not know/
  );
  // What one build is offered is checked per build: a build offered nothing is refused, and
  // so are two answers offered together under one label. Two that are never offered together
  // ("Continue building", clean and vulnerable) may share it.
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-decision", (d) => {
          for (const v of d.values) {
            if (v.when === "build-vulnerable") {
              v.when = "build-vulnerable AND find-experiment";
            }
          }
        })
      ),
    /offers nothing to a build where build-vulnerable hold\(s\)/
  );
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-decision", (d) => (d.values[1].label = d.values[2].label))
      ),
    /offers one label twice to a build where none of its facts hold\(s\)/
  );
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-override", (d) => (d.values[1].label = d.values[0].label))
      ),
    /offers one label twice/
  );
  for (const key of ["build-override", "build-decision"]) {
    assert.throws(
      () => checkScaPrompt(asked(key, (d) => delete d.question)),
      /authors no `question`/,
      key
    );
    assert.throws(
      () => checkScaPrompt(asked(key, (d) => (d.values[1].value = "maybe"))),
      /invalid `value` "maybe"/,
      key
    );
  }
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-decision", (d) => (d.values[2].value = "allow"))
      ),
    /offers `allow` other than once/
  );
  assert.throws(
    () =>
      checkScaPrompt(
        asked("build-override", (d) => (d.values[1].value = "skip"))
      ),
    /offers `skip` other than once/
  );
  // The build and the rescue each name what the build produced, or their one label.
  assert.equal(prompt.buildOutput.failed.label, "The build failed");
  assert.equal(prompt.rescueOutput.failed.label, "The rescue failed");
  for (const key of ["build-output", "rescue-output"]) {
    const noLabel = loadRegistry();
    delete noLabel.doc["llm-sca-review-prompt"][key].failed.label;
    assert.throws(
      () => checkScaPrompt(noLabel),
      (err) => err.message.includes("authors no `label`"),
      key
    );
  }
  // Nobody is asked to compare what the build produced with the submitted XPI: the linter
  // compares it itself, so the prompts offer no such entry.
  assert.equal(prompt.buildMatch, undefined);
  for (const step of ["build", "rescue"]) {
    const text = prompt.steps[step].map((s) => s.text).join("\n");
    assert.ok(!text.includes("LLM_BUILD_XPI_MATCH"), step);
    assert.ok(!text.includes("SUBMITTED_XPI"), step);
  }
  // The build analysis is asked for its issues in the shape and length the hand-back holds
  // them to, filled in from the one place both are kept: the length at load, the shape where
  // the prompt is printed, its file an absolute path in SCA_SOURCE.
  const analyze = prompt.steps.analyze.map((s) => s.text).join("\n");
  assert.ok(analyze.includes(`at most ${MAX_HINT} characters`));
  assert.ok(!analyze.includes("{{maxHint}}"), "{{maxHint}} is filled");
  const printed = scaPromptLines(prompt, "analyze", {
    scaSource: "/work/sca",
    flags: ["--llm-handback /work"],
  }).join("\n");
  assert.ok(printed.includes(resultShape("/work/sca")), printed);
  assert.ok(!printed.includes("{{issueShape}}"), "{{issueShape}} is filled");
  // The intro opens the first prompt of both source review runs, and says how to write.
  assert.ok(prompt.intro.includes(loadRegistry().proseStyle()));
  assert.ok(!prompt.intro.includes("{{proseStyle}}"));
});

// A step may carry a literal example, whose authored line breaks ARE the layout: a step is
// never whitespace-collapsed like an ask. Everything after the step's first paragraph sits
// UNDER its number - the example included, since it belongs to that step, and a paragraph
// left flush-left reads as a step of its own.
test("a step's paragraphs sit under its number, line breaks and all", () => {
  const texts = { frame: "F", handover: "H" };
  const phase = { name: "p", intro: "" };
  const steps = [{ text: 'lead in\n\n{"a": 1,\n"b": 2}\n\ntail out' }];
  const lines = loopPromptLines(texts, phase, steps, {});
  assert.deepEqual(lines.slice(-8, -2), [
    "1. lead in",
    "",
    '   {"a": 1,',
    '   "b": 2}',
    "",
    "   tail out",
  ]);
});

// The prompt prints the preamble parts it is handed, whichever phase it hands out - which
// parts those are is the conditions' answer (src/report/loop.js issue), not the renderer's:
// `spawn` is not always the first phase, and the preamble still has to open pass one.
test("the prompt prints the preamble parts it is handed, above the frame", () => {
  const texts = { frame: "F", handover: "H" };
  const lines = loopPromptLines(texts, { name: "verify", intro: "" }, [], {}, [
    { text: "P" },
  ]);
  assert.ok(lines.indexOf("P") > -1, "the preamble is missing");
  assert.ok(
    lines.indexOf("P") < lines.indexOf("F"),
    "the preamble comes first"
  );
  // None handed, none printed: every pass but the first.
  assert.ok(
    !loopPromptLines(texts, { name: "verify", intro: "" }, [], {}).includes("P")
  );
});

// A registry text is authored as wrapped YAML, so its source line breaks must not survive
// into the prompt - the bullet is re-wrapped to the report width, hanging-indented under
// its marker like every other wrapped list in the report.
test("an authored text is re-wrapped, and its source line breaks do not survive", () => {
  const long = "one two\nthree " + "w".repeat(70) + " tail";
  const lines = loopPromptLines(
    { preamble: "P", frame: long, handover: "H" },
    { name: "p", intro: "" },
    [],
    {}
  );
  assert.ok(lines.includes("one two three"));
  assert.ok(lines.includes("w".repeat(70) + " tail"));
  for (const line of lines) {
    assert.ok(!line.includes("\n"));
  }
});

// ---- the Review Details section ----
// A block of NAMED values, the shape the --llm-auto-review prompt uses for its Submission
// block: the prompt's steps point at these by name, so a name is what the section has to
// print. An SCA review spans TWO artifacts and labels every locus [XPI]/[SCA], so the
// block says what those are - and names the source as the values the run was GIVEN, since
// an agent sent to the source cannot be handed a path it must split first. A
// one-artifact review names one: there is nothing to disambiguate.
test("the header names both artifacts in an SCA review, one otherwise", () => {
  const base = {
    schemaBranch: "release-mv3",
    applicationVersion: "155.0",
    manifestVersion: 3,
    xpi: "/x/a.xpi",
    xpiRoot: "/x/work/xpi/",
    xpiFile: "a.xpi",
  };
  const head = ["", "── Review Details ──", ""];
  const schema = [
    "",
    "schema release-mv3 · Thunderbird 155.0 · manifest_version 3",
  ];
  assert.deepEqual(
    headerLines({
      ...base,
      scaFolders: {
        source: "/x",
        used: "/x",
        packageRoot: "/x/src",
        experiments: "/x/src/addon/experiment-api",
      },
    }),
    [
      ...head,
      "  XPI_FILE",
      "    a.xpi",
      "  XPI_ROOT",
      "    /x/work/xpi/",
      // The copy of the submitted source, which every [SCA] path is relative to.
      "  SCA_SOURCE",
      "    /x",
      // There for an Experiment: what it names was excluded from the WebExtension checks,
      // and nothing else in the report says so.
      "  SCA_EXPERIMENTS",
      "    /x/src/addon/experiment-api",
      ...schema,
    ]
  );
  assert.deepEqual(headerLines(base), [
    ...head,
    "  XPI_FILE",
    "    a.xpi",
    "  XPI_ROOT",
    "    /x/work/xpi/",
    ...schema,
  ]);
  // This section names what was REVIEWED, and nothing about how it is being settled. A
  // run that hands out a phase prints no header at all - the phase that reads the add-on
  // prints the values it needs itself - so nothing here varies with a review flag.
  assert.deepEqual(
    headerLines({ ...base, prompting: true }),
    headerLines(base)
  );
  // The counts are the Summary's, which closes the report.
  assert.ok(!headerLines(base).some((l) => l.includes("error(s)")));
});

// The LLM-facing twin of the block above: links a client can open, not a terminal's
// aligned paths. XPI_FILE links the submitted .xpi under the name it was submitted by.
test("detailLinkLines links every location, XPI_FILE among them", () => {
  const base = {
    schemaBranch: "release-mv3",
    applicationVersion: "155.0",
    manifestVersion: 3,
    xpi: "/x/in/a.xpi",
    xpiFile: "a.xpi",
    xpiRoot: "/x/work/xpi/",
  };
  const lines = detailLinkLines({
    ...base,
    scaFolders: { source: "/x/src", used: "/x/src", packageRoot: "/x/src" },
    summaryFile: "/x/work/summary.md",
    buildFile: "/x/a.build.md",
  });
  assert.deepEqual(lines, [
    "* XPI_FILE: [a.xpi](/x/in/a.xpi)",
    "* XPI_ROOT: [extracted addon](/x/work/xpi/)",
    "* SCA_SOURCE: [source archive](/x/src)",
    "* SCA_BUILD_REPORT: [build.md](/x/a.build.md)",
    "* ADDON_SUMMARY_REPORT: [summary.md](/x/work/summary.md)",
    "",
    "schema release-mv3 · Thunderbird 155.0 · manifest_version 3",
  ]);
  // No XPI_FILE, no XPI_ROOT: an artifact-only meta with neither prints neither row - both
  // are conditional like every other row here, not a fixed preamble.
  assert.deepEqual(detailLinkLines(base).slice(0, 2), [
    "* XPI_FILE: [a.xpi](/x/in/a.xpi)",
    "* XPI_ROOT: [extracted addon](/x/work/xpi/)",
  ]);
  assert.deepEqual(
    detailLinkLines({ ...base, xpiFile: undefined }).slice(0, 1),
    ["* XPI_ROOT: [extracted addon](/x/work/xpi/)"]
  );
});

// Every details block lists its rows grouped by prefix, XPI_ then SCA_ then LLM_, sorted by
// name within each group, and ADDON_SUMMARY_REPORT and REVIEW_REPORT, which only the later
// blocks carry, last.
test("detailRows lists every row in its order", () => {
  const names = detailRows({
    reportFile: "/w/review.md",
    summaryFile: "/w/summary.md",
    rescuedVulnerabilities: { moderate: 0, high: 1, critical: 0 },
    buildMatch: "match",
    buildCopy: "/w/build",
    buildResult: "build succeeded",
    buildOutput: "/w/build/src/dist",
    buildVulnerabilities: { moderate: 1, high: 2, critical: 0 },
    scaFolders: {
      source: "/w/sca",
      used: "/w/rescued",
      packageRoot: "/w/rescued/src",
      experiments: "/w/rescued/api",
    },
    buildSafety: "safe",
    buildFile: "/w/build.md",
    xpiRoot: "/w/xpi/",
    xpiFile: "a.xpi",
    xpi: "/in/a.xpi",
  }).map((row) => row.slice(2, row.indexOf(":")));
  assert.deepEqual(names, [
    "XPI_FILE",
    "XPI_ROOT",
    "SCA_SOURCE",
    "SCA_RESCUED",
    "SCA_BUILD_REPORT",
    "SCA_BUILD_SAFETY_ASSESSMENT",
    "SCA_EXPERIMENTS",
    "SCA_BUILD",
    "SCA_VULNERABILITIES",
    "LLM_BUILD_OUTPUT",
    "LLM_BUILD_RESULT",
    "LLM_BUILD_XPI_MATCH",
    "LLM_RESCUED_VULNERABILITIES",
    "ADDON_SUMMARY_REPORT",
    "REVIEW_REPORT",
  ]);
});

// The add-on's review page on ATN is a row of the block before the ask section only: last,
// labelled by its own address, and only where a listing named one. The other blocks never ask.
test("ATN_URL is the last row of a block that asks for the review page", () => {
  const url = "https://addons.thunderbird.net/en-US/reviewers/review/a";
  const base = {
    xpiFile: "a.xpi",
    xpi: "/in/a.xpi",
    reportFile: "/w/review.md",
    schemaBranch: "release-mv3",
    applicationVersion: "155.0",
    manifestVersion: 3,
  };
  assert.equal(
    detailRows({ ...base, reviewUrl: url }, { reviewPage: true }).at(-1),
    `* ATN_URL: [${url}](${url})`
  );
  const row = (rows) => rows.some((r) => r.includes("ATN_URL"));
  assert.equal(row(detailRows({ ...base, reviewUrl: url })), false);
  assert.equal(row(detailRows(base, { reviewPage: true })), false);
  // The link lines put it before the blank line and the schema line.
  const lines = detailLinkLines(
    { ...base, reviewUrl: url },
    { reviewPage: true }
  );
  assert.equal(lines.at(-3), `* ATN_URL: [${url}](${url})`);
  assert.equal(row(detailLinkLines({ ...base, reviewUrl: url })), false);
});

// A reviewer's own words are never folded away. The display cap does lose a note past 25
// locations and that is settled - a submission with 26 cases of one check is not a review
// anybody finishes - but two places for one host is ordinary, so the same loss here would
// be routine. Cases fold only when their lines would have said the same thing.
test("collapse:subject keeps a case a reviewer wrote about", () => {
  const at = (file, note) => ({
    ruleId: "r",
    severity: "warning",
    message: "one host, two answers",
    file,
    loc: { line: 1 },
    item: "host.example.com",
    hint: null,
    listItem: true,
    collapse: "subject",
    note,
  });
  const out = formatText({
    findings: [
      at("a.js", "reviewer said THIS"),
      at("b.js", "reviewer said THAT"),
      at("c.js", null),
      at("d.js", null),
    ],
    meta: {
      action: "review",
      xpi: "x",
      xpiRoot: "/x/work/xpi/",
      reviewed: true,
    },
  });
  const issues = out.split("── Found Issues ──")[1].split("── Summary ──")[0];
  // Each distinct answer keeps its own line. Only the unanswered cases fold.
  assert.match(
    issues,
    /^ - a\.js:1 - host\.example\.com \(reviewer said THIS\)$/m
  );
  assert.match(
    issues,
    /^ - b\.js:1 - host\.example\.com \(reviewer said THAT\)$/m
  );
  assert.match(issues, /^ - c\.js:1 - host\.example\.com \(\+1 elsewhere\)$/m);
  assert.equal((issues.match(/^ - /gm) || []).length, 3);
});

// Both fillers substitute the values they were GIVEN, so a slot whose key nobody passed
// is not an error to either of them: it survives into the prompt as its own literal text,
// and the agent is told to print a block that is not there. Nothing downstream can tell
// that from prose, which is why it is refused where the prompt is built.
test("a prompt naming a value nothing filled is refused", () => {
  const texts = { frame: "F", handover: "H" };
  const phase = { name: "ask", intro: "" };
  // The two ways a value arrives fail the same way: substituted into a sentence, and
  // handed over as a block on a paragraph of its own (BLOCK_VALUES).
  for (const text of [
    "the schema is {{schemaCache}}",
    "here:\n\n{{details}}",
  ]) {
    assert.throws(
      () => loopPromptLines(texts, phase, [{ text }], {}),
      /the `ask` prompt names \{\{\w+\}\}, which nothing filled/,
      text
    );
  }
  // A value that IS passed renders, and single braces are not slots.
  const filled = loopPromptLines(
    texts,
    phase,
    [{ text: 'here:\n\n{{details}}\n\nand {"a": 1}' }],
    { details: "the block" }
  );
  assert.ok(filled.some((l) => l.includes("the block")));
  assert.ok(filled.some((l) => l.includes('{"a": 1}')));
});

// This document is read as MARKUP at least once - the reviewer opens the .md the loop
// writes and pastes it into a box that renders it - and a `<` there opens a tag. The ones
// whose content is not text swallow everything after them, which is how a real report lost
// its closing lines to a `<template>` named in a response.
//
// Squared off on the way out, so BOTH sources are covered by one pass: the prose is ours to
// write, the subject is the submission's to declare, and neither can be trusted to stay
// bracket-free.
test("the report body squares off every angle bracket, from either source", () => {
  const r = review();
  r.meta.reviewed = true;
  r.findings = [
    {
      ruleId: "minimize-host-permissions",
      severity: "warning",
      // The submission's: <all_urls> is a real permission token, written by its manifest.json.
      item: "<all_urls>",
      listItem: true,
      file: "manifest.json",
      loc: { line: 6 },
      // Ours: a response naming an HTML element it wants the developer to use instead.
      message: "Use textContent or a <template>, never innerHTML.",
    },
  ];
  const text = formatText(r);
  assert.match(text, /Use textContent or a \[template\], never innerHTML\./);
  assert.match(text, /^ - manifest\.json:6 - \[all_urls\]$/m);
  assert.doesNotMatch(text, /[<>]/);

  // The JSON is a machine contract, not a rendered document: a consumer matching on the
  // permission keeps seeing the token the manifest.json wrote.
  const json = JSON.parse(formatJson(r));
  assert.equal(json.findings[0].item, "<all_urls>");
  assert.match(json.findings[0].message, /a <template>/);
});

// The body a clean review produces takes the same way out, so nothing depends on there
// being findings for it to be safe.
test("a report with no findings is squared off too", () => {
  const r = review();
  r.meta.reviewed = true;
  r.verdictIntros = { none: "Nothing found. Read <template> for more." };
  assert.match(formatText(r), /Nothing found\. Read \[template\] for more\./);
});

// The report's own HEADER is a sink for submission text, which is the one place it was not
// guarded. `manifest_version` reaches it as the raw submission value, and an ESC sequence
// there erases the line above - the line manifest-version-mismatch uses to report the bad
// type, so a submission could erase the finding about itself. Asserted both ways: the
// control character is gone AND the value a reader needs is still there, because a guard
// that ate the value would pass the first test alone.
test("the report header strips control characters from submission text", () => {
  const ESC = "3\u001b[2K\u001b[1A";
  const meta = {
    xpi: "/tmp/a\u001b[2K.xpi",
    xpiFile: "a.xpi",
    xpiRoot: "/tmp/root",
    schemaBranch: "release-mv3",
    applicationVersion: "140",
    manifestVersion: ESC,
  };

  for (const [name, out] of [
    ["schemaLines", schemaLines(meta, "/tmp/cache").join("\n")],
    ["headerLines", headerLines(meta).join("\n")],
  ]) {
    assert.ok(!/\u001b/.test(out), `${name} passes no ESC through`);
    assert.match(out, /manifest_version 3/, `${name} keeps the value`);
    assert.match(out, /release-mv3/, `${name} keeps the branch`);
  }
  // The path rows too, not only the schema sentence: the renderer guards what it writes.
  // headerLines is where the paths are - schemaLines names no artifact, because an agent
  // is given each path on the entry it is about.
  assert.ok(!/\u001b/.test(headerLines(meta).join("\n")));
  assert.match(headerLines(meta).join("\n"), /XPI_ROOT\s+\/tmp\/root/);
});

// The listing is no artifact, so its folder is named once, in the block a judging phase is
// given, where the listing cases' instructions read it as LISTING_ROOT - and only where the
// review read a listing.
test("the schema block names LISTING_ROOT exactly where a listing was read", () => {
  const meta = {
    xpiRoot: "/tmp/root",
    schemaBranch: "release-mv3",
    applicationVersion: "140",
    manifestVersion: 3,
  };
  const without = schemaLines(meta, "/tmp/cache");
  assert.equal(
    without.some((l) => l.startsWith("LISTING_ROOT")),
    false
  );
  const withListing = schemaLines(
    { ...meta, listingRoot: "/tmp/sub mission/" },
    "/tmp/cache"
  );
  assert.equal(withListing.at(-1), "LISTING_ROOT /tmp/sub mission/");
  assert.deepEqual(withListing.slice(0, -1), without);
});

// What an agent does where a tool refuses a step of the review is under the heading of
// EVERY prompt, the review loop's and the build check's alike, so no prompt lacks it.
test("every prompt carries the permission rule under its heading, once", () => {
  const registry = loadRegistry();
  const rule = registry.permissionRule();
  assert.match(rule, /ask the reviewer/);
  const once = (lines) => {
    const text = lines.join(" ").replace(/\s+/g, " ");
    return text.split(rule.replace(/\s+/g, " ")).length - 1;
  };
  const values = {
    review: "/w/.review/answers.json",
    command: "webext-linter --llm-handback /w",
  };
  for (const phase of registry.llmPhases().phases) {
    assert.equal(
      once(loopPromptLines(registry.llmPhases(), phase, [], values)),
      1,
      phase.name
    );
  }
  const prompt = registry.llmScaReviewPrompt();
  for (const list of Object.keys(prompt.steps)) {
    assert.equal(
      once(scaPromptLines(prompt, list, { flags: ["--llm-handback /w"] })),
      1,
      list
    );
  }
});

// The machine-readable report already guarded its findings on the stated grounds that a
// consumer may PRINT them. `meta` is read by the same consumer and was spread raw.
test("the JSON report guards meta as it guards findings", () => {
  const out = JSON.parse(
    formatJson({
      meta: {
        manifestVersion: "3\u001b[2K",
        xpiRoot: "/tmp/r\u001b[1A",
        checksRun: ["sync-xhr"],
        reviewed: true,
      },
      findings: [],
    })
  );
  assert.ok(!/\u001b/.test(out.meta.manifestVersion));
  assert.match(out.meta.manifestVersion, /^3/); // the value survives
  assert.ok(!/\u001b/.test(out.meta.xpiRoot));
  assert.match(out.meta.xpiRoot, /^\/tmp\/r/);
  // Only strings are touched - a number or a list cannot carry one, and rewriting them
  // would change what the document MEANS rather than how it prints.
  assert.deepEqual(out.meta.checksRun, ["sync-xhr"]);
  assert.equal(out.meta.reviewed, true);
});

// One sentence, three renderers. They agreed by copy before. Now they agree by
// construction, and this says so - a fourth copy would show up here.
test("the schema sentence is the same in every renderer that names it", () => {
  const meta = {
    xpi: "/tmp/a.xpi",
    xpiFile: "a.xpi",
    xpiRoot: "/tmp/root",
    schemaBranch: "release-mv3",
    applicationVersion: "140",
    manifestVersion: 3,
  };
  const sentence = "release-mv3 · Thunderbird 140 · manifest_version 3";
  assert.ok(
    schemaLines(meta, null).includes(`SCHEMA ${sentence}`),
    "the SCHEMA row is the sentence, unlabelled"
  );
  assert.ok(
    headerLines(meta).includes(`schema ${sentence}`),
    "the header labels the same sentence"
  );
});

/** The developer's text for these findings, uncoloured, as the loop writes it. */
function developerText(findings, earlyExit = null) {
  const registry = loadRegistry();
  return issuesBodyLines(
    orderReview(findings, []).filter((x) => x.kind === "finding"),
    registry.issueHeadings(),
    registry.verdictIntros(),
    undefined,
    { sca: false },
    earlyExit
  ).map(withoutColor);
}

const POINTER = [
  "",
  "You can run an automated review yourself before submitting:",
  "https://github.com/thunderbird/webext-linter",
];

const issue = {
  ruleId: "sync-xhr",
  severity: SEVERITY.WARNING,
  file: "background.js",
  line: 3,
  message: "x",
};

test("a clean report ends with the pointer at this tool", () => {
  const lines = developerText([]);
  assert.deepEqual(lines.slice(-3), POINTER);
  assert.equal(lines.filter((l) => l === POINTER[1]).length, 1);
});

test("a report with findings ends with the pointer at this tool", () => {
  const lines = developerText([issue]);
  assert.deepEqual(lines.slice(-3), POINTER);
  assert.equal(lines.filter((l) => l === POINTER[1]).length, 1);
});

test("an aborted report ends with the pointer, after the abort lines", () => {
  const earlyExit = {
    intro: "Aborted because:",
    reasons: [{ id: "a", text: "A" }],
  };
  const lines = developerText([issue], earlyExit);
  assert.deepEqual(lines.slice(-6), [
    "",
    "Aborted because:",
    "- A",
    ...POINTER,
  ]);
  assert.equal(lines.filter((l) => l === POINTER[1]).length, 1);
});
