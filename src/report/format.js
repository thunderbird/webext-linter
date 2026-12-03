// Renders a finished review (findings + metadata) as either human-readable text
// or JSON. Text goes to stdout so it can be read directly. JSON is
// machine-consumable for CI.
//
// It also renders the two kinds of text that are NOT a finished review: one pass of the
// review loop (loopPromptLines) and the prompts that PREPARE a review (scaPromptLines, the
// whole output of each run in which no review has happened and none can). Both are layout over
// values decided elsewhere, which is why they are here and not in the front-end.
//
// Belongs here: report LAYOUT and chrome - the ReviewMeta typedef, section
// titles, ordering/sorting, line wrapping, the summary line, and the text +
// JSON serialization (including stripping the internal data and the human-only
// manualReview from JSON). Section/structural strings are code-owned here.
//
// Does NOT belong here: per-finding review wording - resolving ruleId/item into
// a `message` is the resolver's job (src/report/responses.js), and that prose
// lives in assets/registry.yaml. The finding data shape is defined in
// src/report/finding.js. Verdict/escalation decisions live in
// src/checks/escalation.js. Reuse the shared canonicalJson helper in
// src/util/json.js rather than adding JSON utilities here.

import path from "node:path";
import {
  SEVERITY,
  SEVERITY_ORDER,
  sortFindings,
  countByRule,
  verdictKey,
} from "./finding.js";
import { orderReview, hasLocus, manualBody, collapseBody } from "./order.js";
import { artifactLabel } from "./artifact.js";
import { holds } from "../checks/condition.js";
import { artifactRoots } from "../lib/artifacts.js";
import { red, yellow, blue, brightCyan, grey } from "../util/color.js";
import { displayLine, displayPath, wrapText } from "../util/text.js";
import { resultShape } from "../config.js";

/** @param {string} s @returns {string} */
const identity = (s) => s;

// On an interactive screen, error findings are red and warnings yellow (info
// stays plain). A no-op unless the CLI enabled color (color.js).
const SEV_COLOR = {
  [SEVERITY.ERROR]: red,
  // A hold stops the submission as an error does, so it is read with that weight.
  [SEVERITY.HOLD]: red,
  [SEVERITY.WARNING]: yellow,
  [SEVERITY.INFO]: identity,
};

/**
 * @typedef {object} ReviewResult
 * @property {import("./finding.js").Finding[]} findings
 * @property {ReviewMeta} meta   Run metadata (addon path, schema source, etc.).
 * @property {Record<string, string>} [issueHeadings]  Per-severity Issues
 *   headings ({ error?, warning?, info? }), registry-owned.
 * @property {Record<string, string>} [verdictIntros]  Issues-section preamble
 *   ({ none?, feedback?, hold?, rejected? }), registry-owned.
 * @property {import("../lib/enum.js").ReviewMode} [mode]  The review mode. In SCA each finding's
 *   file:line is labelled by artifact ([XPI]/[SCA]) and the Found Issues section gets a
 *   legend footer. XPI reviews add neither. See src/report/artifact.js.
 */

/**
 * @typedef {object} ReviewMeta
 * @property {string} action
 * @property {string} xpi  The shipped add-on - the artifact users install - in EVERY
 *   review, resolved. Named for the ARTIFACT, never for its role: a field meaning "the
 *   review target" names a different one in each mode, and no reader can tell which. For
 *   the JSON report only - the text renderers print xpiFile and xpiRoot instead.
 * @property {string} xpiRoot  Where that artifact IS, readable, on disk - the folder this
 *   run extracted or copied it into, `xpi/` in the work folder (src/addon/load.js). Always set, for every review: unlike summaryFile/buildFile below, this
 *   is not conditional on how the review is run.
 * @property {string} xpiFile  What was submitted, by name and not by path - the .xpi as
 *   ATN named it, or the folder's name where the submission arrived unpacked. It is what
 *   a reviewer recognises the submission by. Always set, alongside xpiRoot.
 * @property {import("../addon/package-root.js").ScaFolders} [scaFolders]  SCA review, and only
 *   there: the source archive's copy, the copy the review read, the package root, where the
 *   package file and the lock are read, and the Experiment implementation folder where the
 *   add-on declares Experiments. Its files are privileged code and are excluded from the
 *   WebExtension checks, so naming it is how a reader sees that anything was.
 * @property {string} [listingRoot]  The `listing/` folder of the submission folder the ATN
 *   listing was read from (src/addon/listing.js), where --llm-auto-review was given one that
 *   records it.
 * @property {string} [reviewUrl]  The add-on's review page on ATN, from the same folder.
 * @property {boolean} reviewed
 * @property {string} [schemaBranch]
 * @property {string} [schemaSource]
 * @property {string} [schemaChannel]  The auto-detected schema channel used.
 * @property {string} [applicationVersion]
 * @property {number} [manifestVersion]
 * @property {string[]} [checksRun]  Ids of the checks that ran.
 * @property {string} [summaryFile]  Where the --llm-review prompt's reader writes the
 *   summary report for the reviewer - in the review's work folder, beside the review
 *   file (src/util/dest.js workPaths). Named by this tool, written and read by neither.
 * @property {string} [buildFile]  The same, for what building the add-on takes: named only
 *   in a source code review, and in the Review Details only where the build check wrote it
 *   (src/report/loop.js detailsMeta).
 * @property {string} [buildIssuesFile]  Where the build check wrote what the build reaches for
 *   outside the declared dependencies, as the build analysis listed it: in the Review Details
 *   only where it was written (src/report/loop.js detailsMeta).
 * @property {string} [buildOutput]  The file or folder the agent's build produced in the
 *   build check, as its record holds it: set by the loop (src/report/loop.js detailsMeta)
 *   only where the agent built the add-on, since the reviewer may decline the build and a
 *   build may fail.
 * @property {string} [reportFile]  Where the text the reviewer sends to the developer is
 *   written - in the work folder with the other two. Unlike them this tool WRITES it
 *   (src/report/report-file.js), which is why it is named for every review rather than
 *   only when some step prints.
 * @property {boolean} [prompting]  This run handed out a PHASE of the review loop, so
 *   its whole output is that prompt: the report is not printed beside it, and neither is
 *   the header or the Summary.
 * @property {import("./finding.js").ManualItem[]} [manualReview]  The manual-review
 *   to-do list, each item tagged with `extended` (it escalated from a check) and
 *   `section` (which of the two extended lists it belongs to). The report splits it
 *   into three sections on those two tags - see src/report/order.js. Text-only:
 *   dropped from JSON.
 * @property {?{items: object[]}} [preSweep]  The blind-spot sweeps to run
 *   before settling the review: one bare item per sweep a check that ran authors. Each
 *   says which ARTIFACT it is about, and carries no finding and no locus - it is the job,
 *   not its result.
 *   Text-only: dropped from JSON.
 * @property {?{intro: string, reasons: {id: string, text: string}[]}} [earlyExit]
 *   Why the review was ABORTED, when it was: the authored line and the reasons it lists, each
 *   with the id that named it (src/report/early-exit.js). Absent on a review that ran to
 *   the end. Unlike the two above it is KEPT in the JSON: it is a statement about the
 *   review rather than an instruction to a reader, and a consumer deciding whether to
 *   auto-reject needs to know the review did not finish. Such a consumer matches the ids,
 *   which a wording edit does not change.
 */

// The titles the report prints over its sections, keyed by the section a sequence item
// carries (src/report/order.js). One definition, because an entry names an item's
// section with the same string the prose prints - and the --llm-review prompt refers to
// both by that name.
//
// `preSweep` is the one title here that names no sequence section: it is not an item of
// the numbered review (it settles nothing and carries no reference), but the report, the item
// file and the prompt still have to call it one thing, which is what this map is for.
// It is titled STANDARD because, like the standard manual checks, it is carried by every
// submission rather than raised by one - the pairing is deliberate: the two standard
// sections are the review done on everything, by reading and by hand.
// The one line above every list of things a person works through by hand - the two
// extended sections, the standard manual list, and the swept blind spots. One sentence
// rather than one per section: they differ in WHAT is listed, never in what the reader
// does with it, and four wordings for one instruction is four chances to drift.
const TODO_LEAD = "Continue manual review for the following checks:";

export const SECTION_TITLES = Object.freeze({
  issues: "Found Issues",
  code: "Extended Code Review",
  extendedManual: "Extended Manual Review",
  preSweep: "Standard Code Review",
  standard: "Standard Manual Review",
});

/**
 * Render the review result as human-readable text.
 *
 * @param {ReviewResult} review
 * @returns {string}
 */
export function formatText(review) {
  // The complete text report: the body, then the verdict tally LAST, so the verdict
  // closes the report.
  const lines = [
    ...reviewBodyLines(review),
    ...summaryLines(
      review.findings,
      review.meta.manualReview ?? [],
      review.meta.preSweep ?? null
    ),
  ];
  // The Review Details section is printed live by the pipeline after the review
  // (src/pipeline.js), not here, so drop the blank that section() prepends to
  // the first section, opening the report body at "── Found Issues ──".
  if (lines[0] === "") {
    lines.shift();
  }
  return lines.join("\n");
}

/**
 * The report body lines - Found Issues and the four to-do sections -
 * WITHOUT the trailing Summary tally.
 *
 * The order and the entry grouping come from orderReview: this function only draws what
 * that sequence already decided (src/report/order.js).
 * @param {ReviewResult} review
 * @returns {string[]}
 */
function reviewBodyLines(review) {
  const { findings: issues, meta, issueHeadings, verdictIntros, mode } = review;
  const ordered = orderReview(issues, meta.manualReview ?? []);
  const todo = (section) =>
    ordered.filter((x) => x.kind === "todo" && x.section === section);
  const labelOf = locusLabeler(mode);
  return [
    ...issuesLines(
      ordered.filter((x) => x.kind === "finding"),
      issueHeadings,
      verdictIntros,
      labelOf,
      mode,
      meta.earlyExit ?? null
    ),
    ...manualSection(todo("code"), SECTION_TITLES.code, brightCyan, labelOf),
    ...manualSection(
      todo("extendedManual"),
      SECTION_TITLES.extendedManual,
      brightCyan,
      labelOf
    ),
    // Beside the standard manual checks, and before them: the two STANDARD sections are
    // the review every submission gets - this one done by reading, that one by hand - so
    // they read as a pair after the extended sections, which are raised by this
    // submission in particular. A review that was ABORTED keeps only the reading half: the
    // questions were never put to anyone (src/report/early-exit.js).
    ...preSweepSection(meta.preSweep ?? null, artifactRoots(meta)),
    ...manualSection(todo("standard"), SECTION_TITLES.standard, blue, labelOf),
  ];
}

/**
 * One numbered step of a prompt: the first paragraph carries the "N. " marker and every
 * paragraph after it is indented to sit beneath it.
 *
 * Both prompts lay their steps out this way, from one function, because a continuation
 * left flush-left reads as a step of its own - and so does the literal example a step
 * carries, which belongs to that step. The numbers are the caller's: it numbers what
 * survived its own filtering, which is why no step may number itself.
 *
 * Authored line breaks inside a paragraph are the layout and wrapText keeps them. `blocks`
 * let a caller render a paragraph itself, each matched by its whole authored text: its
 * lines are printed VERBATIM, however many there are, because they are not prose. Every
 * user needs that for the same reason - a command split across lines is a command to
 * reassemble (the SCA prompt's flags, and the review prompt's own hand-back), and so is a
 * table of named values (the paths a review hands its build agent).
 *
 * A LIST rather than one, because a single prompt can carry more than one, each in its
 * own step.
 * @param {number} n  The step's number, as printed.
 * @param {string} text  The authored step.
 * @param {{name: string, lines: string[]}[]} [blocks]  Paragraphs the caller renders.
 * @returns {string[]}
 */
function stepLines(n, text, blocks = []) {
  const marker = `${n}. `;
  const indent = " ".repeat(marker.length);
  const [first, ...rest] = text.split("\n\n");
  const out = [...wrapText(`${marker}${first}`)];
  for (const paragraph of rest) {
    out.push("");
    const block = blocks.find((b) => paragraph.trim() === b.name);
    if (block) {
      // An empty line takes no indent: a line of spaces is trailing whitespace in
      // something a reader may copy out whole.
      out.push(...block.lines.map((line) => (line ? `${indent}${line}` : "")));
    } else {
      out.push(...wrapText(paragraph, indent));
    }
  }
  return out;
}

/** The prompt values that are handed to a step as a BLOCK rather than substituted into
 *  its prose: printed line for line, never re-wrapped. Three are tables, and a wrapped row
 *  is one nobody can read back - the schema block because its reader looks values up in
 *  it, the Review Details block and the closing tally because the reviewer is given them as
 *  they stand. The hand-back command and the review file's path are the other two: the
 *  command is run exactly as printed, and the path is the file the agent opens - a line
 *  break inside either names a folder or a file that does not exist. */
const BLOCK_VALUES = new Set([
  "schema",
  "details",
  "buildDetails",
  "tally",
  "reviewLink",
  "command",
  "review",
]);

/**
 * One pass of the REVIEW LOOP, printed: the prompt the agent reads this time round.
 *
 * Five layers, and only the middle two vary by phase:
 *
 *   PREAMBLE  the parts whose condition holds - on the first prompt only, and not where
 *             that prompt is already the closing one. What is about to happen, and the one
 *             standing rule about reading code against the schema. No input path is named here - a block
 *             headed "what is being reviewed" reads as an assignment, and invites the agent
 *             to go and read it before a step asks.
 *   FRAME     the file, and that it changed since the last pass. The linter's, every pass.
 *   INTRO     the phase's, and often empty: an intro earns its text only where the steps
 *             alone would let the agent do work that is not its own.
 *   STEPS     the phase's, numbered over what survived its conditions. No step numbers
 *             itself.
 *   HANDOVER  ONE text, appended as the last numbered step, so no phase can forget to say
 *             how to hand back and no author has to know which phase is last.
 *
 * The values a step names are filled here rather than carried in the file: `{{paths}}`-style
 * blocks are printed by the step that uses them, which is the same rule today's prompt
 * follows - a path is printed by the thing that needs it.
 * @param {{frame: string, handover: string, permissionRule?: string}} texts  From
 *   registry.llmPhases().
 * @param {{name: string, intro: string}} phase
 * @param {{text: string}[]} steps  Already filtered by src/report/phases.js stepsOf.
 * @param {Object<string, string>} values  What the texts and steps name: review, command,
 *   schemaCache, description, schema, details, tally. The review file, the
 *   command and the last three are laid out as blocks rather than substituted into prose
 *   (BLOCK_VALUES).
 * @param {{text: string}[]} [preamble]  The preamble parts this prompt prints, already
 *   filtered by their conditions (src/report/loop.js promptLines) - none on every pass but the
 *   first.
 * @returns {string[]}
 */
export function loopPromptLines(texts, phase, steps, values, preamble = []) {
  // Everything BUT the value blocks, which promptProse and stepLines lay out unwrapped.
  const fill = (text) =>
    Object.entries(values).reduce(
      (acc, [name, value]) =>
        BLOCK_VALUES.has(name) ? acc : acc.split(`{{${name}}}`).join(value),
      text
    );
  // A block of named values is laid out rather than substituted into the prose: it must NOT
  // be wrapped. A path split across two lines is a path nobody can copy, and the agent is
  // being told where to look.
  const blocks = [...BLOCK_VALUES]
    .filter((name) => values[name])
    .map((name) => ({ name: `{{${name}}}`, lines: values[name].split("\n") }));
  const lines = [...section("LLM Prompt"), ""];
  // Under the heading of every prompt: what to do where a tool refuses a step of the review.
  if (texts.permissionRule) {
    lines.push(...promptProse(texts.permissionRule), "");
  }
  for (const part of preamble) {
    lines.push(...promptProse(fill(part.text)), "");
  }
  // The closing phase (`end`) is neither read from the review file nor handed back: the
  // review ends with it, so it names no file to re-read and carries no hand-back step.
  const closing = phase.answer === "end";
  if (!closing) {
    lines.push(...promptProse(fill(texts.frame), blocks));
  }
  if (phase.intro) {
    lines.push("", ...promptProse(fill(phase.intro)));
  }
  // The handover is the last numbered step, not a trailer: the agent follows a numbered
  // list, and a hand-back tacked on as prose is the one instruction it can skim past.
  const all = [
    ...steps.map((s) => s.text),
    ...(closing ? [] : [texts.handover]),
  ];
  all.forEach((text, i) => {
    // One blank line between parts: a prompt with no frame opens on its steps, straight
    // after the blank line below its heading.
    if (lines.at(-1) !== "") {
      lines.push("");
    }
    lines.push(...stepLines(i + 1, fill(text), blocks));
  });
  assertFilled(lines, phase.name);
  return lines;
}

/**
 * Refuse a prompt that still names a value nobody supplied.
 *
 * Both fillers substitute the values they were GIVEN, so a slot whose key is missing is
 * not an error to either of them - it survives into the prompt as its own literal text,
 * and the agent is told to print a block that is not there. Nothing downstream can tell
 * that from prose.
 *
 * Checked on the rendered lines rather than per text, because the two ways a value
 * arrives - substituted into a sentence, or handed over as a block - fail the same way
 * and a caller forgetting a key does not know which kind it forgot.
 * @param {string[]} lines  The rendered prompt.
 * @param {string} phase  Named in the error: which prompt was being built.
 * @returns {void}
 */
function assertFilled(lines, phase) {
  const unfilled = new Set();
  for (const line of lines) {
    for (const slot of line.match(/\{\{[A-Za-z]+\}\}/g) ?? []) {
      unfilled.add(slot);
    }
  }
  if (unfilled.size) {
    throw new Error(
      `the \`${phase}\` prompt names ${[...unfilled].join(", ")}, which nothing filled - ` +
        "every value a step names has to be passed by the run that builds it"
    );
  }
}

/**
 * A block of authored prose: paragraphs wrapped to the report width and kept apart.
 *
 * The source line breaks do NOT survive. A registry text is authored as wrapped YAML, so
 * its breaks are an artefact of where the author's editor ended a line - re-wrapping here
 * is what stops one turning up mid-sentence in the prompt.
 *
 * A VALUE BLOCK is the exception, and is printed exactly as authored: every line of it is
 * a name and a path, or a path alone. Those must not be wrapped - a wrapped path is a path
 * nobody can copy - and must not be collapsed, or two values become one line. So is a
 * paragraph that is a placeholder alone and one of `blocks` (BLOCK_VALUES), printed as its
 * value stands.
 * @param {string} text
 * @param {{name: string, lines: string[]}[]} [blocks]
 * @returns {string[]}
 */
function promptProse(text, blocks = []) {
  const out = [];
  text.split("\n\n").forEach((paragraph, i) => {
    if (i > 0) {
      out.push("");
    }
    const block = blocks.find((b) => paragraph.trim() === b.name);
    if (block) {
      out.push(...block.lines);
      return;
    }
    if (isValueBlock(paragraph)) {
      out.push(
        ...paragraph
          .trim()
          .split("\n")
          .map((l) => `  ${l.trim()}`)
      );
      return;
    }
    out.push(...wrapText(paragraph.replace(/\s+/g, " ").trim()));
  });
  return out;
}

/** Whether every line opens with a NAME - an all-caps token and then its value, which is
 *  what a block of named paths looks like and what no sentence does. Such a block is
 *  printed exactly as given: a wrapped path is one nobody can copy, and a collapsed one
 *  joins two values into a line that names neither. */
function isValueBlock(paragraph) {
  const lines = paragraph.trim().split("\n");
  return lines.every((l) => /^[A-Z][A-Z0-9_]*\s/.test(l.trim()));
}

/** The values the `experiment-folder` prompt hands its reader, in the order its steps use
 *  them. Named here because the prompt's steps name them: the facts are a table the reader
 *  looks up, never a sentence they have to extract a path from. The first three are read off
 *  the submission. EXTRACT_TO is the work folder's own: where the linter extracted the source
 *  archive. */
const SUBMISSION_VALUES = [
  ["XPI", (v) => v.submission.xpi],
  ["SOURCE_ARCHIVE", (v) => v.submission.source],
  ["FOLDER", (v) => v.submission.folder],
  ["EXTRACT_TO", (v) => v.extractTo],
];

/**
 * A block of NAMED values: the name on its own line, its value indented beneath it.
 *
 * Every value then starts at one known column whatever its name is, and no line holds two
 * things. Never wrapped, because these are paths: one split across lines is one a reader
 * has to reassemble. The paths are ours - a folder we were given, a file we named - but
 * they travel through a submission's own file names, so they are made safe to show
 * (displayPath), which strips what could forge a line and alters nothing else: these are
 * copied back, so a path we changed is a path the reader cannot use.
 *
 * One renderer for both blocks that use this shape - the SCA prompt's Submission and the
 * report's Review Details - because the prompt's steps look a value up in whichever of
 * them the run printed, and a reader learns the shape once.
 * @param {[string, string][]} entries  Name and value, in the order they print.
 * @returns {string[]}
 */
function valueLines(entries) {
  return entries.flatMap(([name, value]) => [
    `  ${name}`,
    `    ${displayPath(value)}`,
  ]);
}

/**
 * One prompt of the build check of a source code review: the whole output of the run that
 * prints it, since no review has run when it prints, and none can until its reader does what
 * it says.
 *
 * One renderer for every one of them (SCA_PROMPT_STEPS), so they read alike. Three parts on
 * purpose. The VALUES are `NAME` with its value beneath it, never wrapped, so a reader takes
 * a path by looking up a name rather than by parsing a sentence: the Submission block on the
 * `experiment-folder` prompt - EXTRACT_TO among them, where the linter extracted the source -
 * ANSWERS on every prompt, and the Build block: SCA_SOURCE, SCA_PACKAGE_ROOT and
 * SCA_BUILD_REPORT on the `analyze` prompt, SCA_PACKAGE_ROOT, LLM_BUILD_ROOT and
 * SCA_BUILD_REPORT on the build's, and RESCUE_ROOT, LLM_BUILD_ROOT and SCA_BUILD_REPORT on
 * the rescue's. The STEPS are prose, and they name those given values - and the one the
 * reader of `experiment-folder` has to work out, <SCA_EXPERIMENTS> - instead of carrying
 * paths themselves. The FLAGS are the finished command, one flag per line, filled into the
 * step that says to run it, and the COPY is the rescue's two commands that make the build
 * copy, filled into its step the same way.
 * The intro opens a run's first prompt only (`first`): it says what the build check is, once.
 *
 * A step whose `when:` does not hold is dropped, and the surviving steps are numbered 1..N
 * here, so no step may number itself.
 * @param {{intro: string, steps: Record<string, {when: ?object, text: string}[]>}} prompt
 *   From registry.llmScaReviewPrompt().
 * @param {string} list  Which prompt: one of SCA_PROMPT_STEPS.
 * @param {object} values
 * @param {boolean} [values.first]  The run's first prompt, which opens with the intro: the
 *   `experiment-folder` prompt of --llm-auto-review for an add-on with Experiments, or else
 *   the `analyze` prompt.
 * @param {{folder: string, xpi: string, source: string}} [values.submission]  From
 *   scaSubmission(), on the `experiment-folder` prompt alone.
 * @param {string} [values.extractTo]  Beside `submission`: where the linter extracted the
 *   source archive, the `sca` folder of the work folder (src/util/dest.js workPaths), ending
 *   in a separator so it reads as the folder it is.
 * @param {string} [values.buildProcess]  Where the build report is written, the work
 *   folder's build.md: on the analyze, build and rescue prompts.
 * @param {string} [values.answers]  The review file the answers are handed back in: on every
 *   prompt after `experiment-folder`, and on `experiment-folder` where it asks for the
 *   Experiment folder.
 * @param {string} [values.scaSource]  On the analyze prompt: the copy of the extracted source
 *   archive, `sca/`, all of which the build analysis reads.
 * @param {string} [values.scaPackageRoot]  On the analyze and build prompts: the package
 *   root, in `sca/`.
 * @param {string} [values.buildRoot]  On the build and rescue prompts: the package root in
 *   `build/`, where the agent builds.
 * @param {string[]} [values.buildDetails]  On the override-unsafe and decision prompts: the
 *   Build Review Details block, its waiting line included, filled into the step that shows it.
 * @param {string} [values.rescueRoot]  On the rescue prompt: the package root in the rescued
 *   copy.
 * @param {string[]} [values.copy]  On the rescue prompt: the commands that replace `build/`
 *   with a copy of the whole `rescued/`, composed by the front-end.
 * @param {string[]} values.flags  The command the prompt's run prints, composed by the
 *   front-end (src/cli.js), which owns the flag names: the finished flag lines. Laid out
 *   here, never added to, trimmed or second-guessed.
 * @param {boolean} [values.findExperiment]  Whether `experiment-folder` asks for the
 *   Experiment folder (src/build-check/steps.js asksExperiments).
 * @param {boolean} [values.buildOverridden]  On the decision prompt: whether the reviewer
 *   overrode an unsafe verdict at `override-unsafe`, which already showed the Build Review
 *   Details.
 * @returns {string[]}
 */
export function scaPromptLines(prompt, list, values) {
  const lines = [...section("SCA Review Prompt")];
  // Under the heading of every prompt: what to do where a tool refuses a step of the review.
  if (prompt.permissionRule) {
    lines.push("", ...wrapText(prompt.permissionRule));
  }
  if (values.first) {
    lines.push("", ...wrapText(prompt.intro));
  }
  if (values.submission) {
    lines.push(
      "",
      "Submission:",
      ...valueLines(SUBMISSION_VALUES.map(([name, of]) => [name, of(values)]))
    );
  }
  if (values.answers) {
    lines.push(
      "",
      "Review file:",
      ...valueLines([["ANSWERS", values.answers]])
    );
  }
  // The analyze, build and rescue prompts' folders, each where it is given.
  const build = [
    ["SCA_SOURCE", values.scaSource],
    ["SCA_PACKAGE_ROOT", values.scaPackageRoot],
    ["RESCUE_ROOT", values.rescueRoot],
    ["LLM_BUILD_ROOT", values.buildRoot],
    ["SCA_BUILD_REPORT", values.buildProcess],
  ].filter(([, value]) => value);
  if (build.length) {
    lines.push("", "Build:", ...valueLines(build));
  }
  // The flags are a command, composed elsewhere - but they travel through a submission's
  // own file names, so they are made safe to show like every other line here. displayPath,
  // not displayLine: this command names the very files the block above it names, and its
  // reader RUNS it. Collapsing a run of spaces inside a quoted path hands them a command
  // for a file that does not exist - or, worse, for a different one that does.
  const command = values.flags.map(displayPath);
  // The facts these prompts' conditions can name (SCA_PROMPT_FACTS): whether
  // `experiment-folder` asks for the Experiment folder, and whether `decision` follows an
  // override of an unsafe verdict.
  const facts = new Set([
    ...(values.findExperiment ? ["find-experiment"] : []),
    ...(values.buildOverridden ? ["build-overridden"] : []),
  ]);
  const steps = prompt.steps[list].filter(
    (step) => step.when === null || holds(step.when, facts)
  );
  steps.forEach((step, i) => {
    // The flags are a paragraph of their own and are NOT wrapped - a command split across
    // lines is a command to reassemble - so they are rendered here and slotted in.
    lines.push(
      "",
      ...stepLines(i + 1, step.text, [
        { name: "{{flags}}", lines: command },
        { name: "{{buildDetails}}", lines: values.buildDetails ?? [] },
        { name: "{{copy}}", lines: (values.copy ?? []).map(displayPath) },
        // The shape of one build safety issue, its file an absolute path in SCA_SOURCE.
        {
          name: "{{issueShape}}",
          lines: values.scaSource ? [resultShape(values.scaSource)] : [],
        },
      ])
    );
  });
  return lines;
}

/**
 * What a judging phase's verdicts are judged against: the schema, and the ATN listing where
 * the review read one.
 *
 * NOT the artifacts: every path an agent is given is given per entry, resolved against
 * the artifact that entry is about (src/report/handback.js entriesFor). A root printed
 * once, above a list of relative paths, would leave the agent to join them - and in a
 * source review to pick which root first, which is a step it can get wrong in silence.
 * The listing is no artifact: its cases name no file and no root (src/lib/listing-cases.js),
 * and their instructions read it as LISTING_ROOT, so its folder is named here, once.
 *
 * SCHEMA is a line, not a path: the cache holds several branches, and the one this review
 * read is the only one its verdicts mean anything against.
 * @param {import("./format.js").ReviewMeta} meta
 * @param {?string} schemaCache  Where the snapshots live.
 * @returns {string[]}
 */
export function schemaLines(meta, schemaCache) {
  const values = [];
  if (schemaCache) {
    values.push(["SCHEMA_CACHE", schemaCache]);
  }
  values.push(["SCHEMA", schemaSentence(meta)]);
  if (meta.listingRoot) {
    values.push(["LISTING_ROOT", meta.listingRoot]);
  }
  // Guarded by the RENDERER, the way valueLines guards the rows it lays out: one of these
  // is a path the reviewer gave and one is read from the submission, and a row added later
  // should not have to remember.
  return values.map(([name, value]) => `${name} ${displayPath(value)}`);
}

/**
 * Review Details: what was reviewed, and against which schema.
 *
 * Printed with the REPORT, and never beside a prompt: an agent is given each path on the
 * entry it is about (src/report/handback.js entriesFor), and a name printed with no step
 * behind it is an instruction with nothing to do.
 *
 * The paths are a block of NAMED values (valueLines), the shape the --llm-auto-review
 * prompt uses for its own Submission block.
 *
 * An SCA review spans TWO artifacts and the reader has to know which is which: the report
 * labels every locus [XPI]/[SCA], and the block names the artifacts behind those labels -
 * the shipped add-on as XPI_FILE (what was submitted, by name) and XPI_ROOT (where its
 * files can be READ, packed or not), and the [SCA] side as the copies the run read: the
 * submitted source as SCA_SOURCE, and the rescued copy as SCA_RESCUED where the review read
 * one, which every [SCA] path is relative to, and SCA_EXPERIMENTS when one was named.
 * Each stands on its own line rather than being composed into one path, because each is a
 * value its reader hands back - to this tool as a flag, or to an agent as a folder to read.
 *
 * The schema line stays prose beneath the block: nothing looks it up by name.
 * @param {ReviewMeta} meta
 * @returns {string[]}
 */
export function headerLines(meta) {
  // The pipeline prints this section AFTER runChecks, so every value here names
  // something the review has already read.
  //
  // XPI_FILE and XPI_ROOT, not one XPI path: what was submitted, said the way a reviewer
  // says it, and where this run put it so it can be READ. One path row answers neither:
  // it names a file nothing reads, in a spelling nobody repeats back.
  const values = [
    ["XPI_FILE", meta.xpiFile],
    ["XPI_ROOT", meta.xpiRoot],
    ...(meta.listingRoot ? [["LISTING_ROOT", meta.listingRoot]] : []),
  ];
  // The source copies (sourceRows), and the Experiment folder where there is one, whose files
  // were excluded from the WebExtension code checks - which nothing else in the report says.
  const folders = meta.scaFolders;
  if (folders) {
    values.push(
      ...sourceRows(folders).map(([name, , folder]) => [name, folder]),
      ...(Object.hasOwn(folders, "experiments")
        ? [["SCA_EXPERIMENTS", folders.experiments]]
        : [])
    );
  }
  return [
    ...section("Review Details"),
    "",
    ...valueLines(values),
    "",
    schemaLine(meta),
  ];
}

/**
 * What the review's verdicts mean anything against, as one sentence - the THREE renderers
 * that name it read it from here: the terminal header and the chat header below, and the
 * block a judging phase is given (schemaLines).
 *
 * Guarded here, which is the point of it being one place: `manifestVersion` is the raw
 * submission value, and a manifest_version carrying an ESC sequence erases the line above
 * it - which is the line manifest-version-mismatch uses to report the bad type. One
 * sentence, one guard, and a renderer added later inherits it.
 * @param {ReviewMeta} meta
 * @returns {string}
 */
function schemaSentence(meta) {
  return displayLine(
    `${meta.schemaBranch} · Thunderbird ${meta.applicationVersion ?? "?"}` +
      (meta.manifestVersion != null
        ? ` · manifest_version ${meta.manifestVersion}`
        : "")
  );
}

/** The same sentence, labelled, for the two renderers that print it as a line of prose
 *  rather than as a named value. */
function schemaLine(meta) {
  return `schema ${schemaSentence(meta)}`;
}

/**
 * The same facts as headerLines, written for a CHAT rather than a terminal.
 *
 * Two renderers rather than one with a flag, because almost nothing survives the crossing:
 * a terminal gets an aligned block of indented paths, a chat gets a list of links a reader
 * can click. The two agree on WHICH facts are named and on nothing else, and a single
 * renderer trying to be both would be a chain of conditionals around every line.
 *
 * Each row carries its own link text rather than deriving one from its path. Some of these
 * the reviewer supplied (XPI_FILE) and some this tool named - and a name this tool chose
 * ends in a timestamp, which is not what a reader wants to click. Naming each row for what it
 * IS reads the same either way, so the block does not depend on which kind a path is.
 *
 * XPI_FILE links the submitted .xpi under the name it was submitted by.
 * @param {ReviewMeta} meta
 * @param {{reviewPage?: boolean}} [options]  `reviewPage` adds the ATN_URL row (detailRows).
 * @returns {string[]}
 */
export function detailLinkLines(meta, options) {
  return [...detailRows(meta, options), "", schemaLine(meta)];
}

/**
 * The rows naming the source copies a review read, as [name, link text, folder]: SCA_SOURCE,
 * the copy of the submitted source, and SCA_RESCUED, the rescued copy the review read instead,
 * where it read one. Every [SCA] path is relative to the copy the review read.
 * @param {import("../addon/package-root.js").ScaFolders} folders
 * @returns {[string, string, string][]}
 */
function sourceRows(folders) {
  return [
    ["SCA_SOURCE", "source archive", folders.source],
    ...(folders.used === folders.source
      ? []
      : [
          [
            "SCA_RESCUED",
            "rescued source (reduced/fixed dependencies)",
            folders.used,
          ],
        ]),
  ];
}

/**
 * The details rows alone, one per value the meta holds, in the blocks' order: every details
 * block is these rows (src/report/loop.js detailsMeta), and the Review Details add the
 * schema line. XPI_FILE is named by what was submitted and LLM_BUILD_OUTPUT by its own
 * basename, which is what the submission and the build called them.
 *
 * The rows are grouped by prefix. XPI_ and SCA_ describe the submission, the build report
 * and its safety assessment among them, since both are about how the source builds. LLM_ is
 * what the agent's own build attempt produced. ADDON_SUMMARY_REPORT and REVIEW_REPORT, which
 * only the later blocks carry, come last.
 *
 * SCA_SOURCE is the copy of the submitted source, and SCA_RESCUED the rescued copy the review
 * read instead, where there is one (sourceRows). SCA_BUILD is the copy the agent built in,
 * named where it built or tried to. SCA_VULNERABILITIES counts the submitted lock, and
 * LLM_RESCUED_VULNERABILITIES the rescued copy's lock where the agent attempted a rescue.
 * @param {ReviewMeta & {buildSafety?: string,
 *   buildVulnerabilities?: import("../build-check/audit.js").VulnerabilityCounts,
 *   rescuedVulnerabilities?: import("../build-check/audit.js").VulnerabilityCounts,
 *   buildResult?: string, buildCopy?: string, buildMatch?: string}} meta  The review's meta
 *   and what it holds beside it: the build judgement, the submitted lock's vulnerable
 *   packages by severity and the rescued copy's, the wording of what came of the build, the
 *   copy the agent built in, and the agent's comparison of its output with the submitted
 *   XPI, shown only beside that output.
 * @param {{reviewPage?: boolean}} [options]  `reviewPage` adds ATN_URL, the add-on's review
 *   page on ATN, as the last row: only the block before the ask section asks for it.
 * @returns {string[]}
 */
export function detailRows(meta, { reviewPage = false } = {}) {
  const counted = ({ moderate, high, critical }) =>
    `${moderate} moderate, ${high} high, ${critical} critical`;
  const rows = [];
  if (meta.xpiFile) {
    rows.push(["XPI_FILE", displayLine(meta.xpiFile), meta.xpi]);
  }
  if (meta.xpiRoot) {
    rows.push(["XPI_ROOT", "extracted addon", meta.xpiRoot]);
  }
  if (meta.listingRoot) {
    rows.push(["LISTING_ROOT", "ATN listing", meta.listingRoot]);
  }
  const folders = meta.scaFolders;
  if (folders) {
    rows.push(...sourceRows(folders));
  }
  if (meta.buildFile) {
    rows.push(["SCA_BUILD_REPORT", "build.md", meta.buildFile]);
  }
  if (meta.buildSafety) {
    rows.push(["SCA_BUILD_SAFETY_ASSESSMENT", null, meta.buildSafety]);
  }
  if (meta.buildIssuesFile) {
    rows.push([
      "SCA_BUILD_SAFETY_ISSUES",
      "build-issues.md",
      meta.buildIssuesFile,
    ]);
  }
  if (folders && Object.hasOwn(folders, "experiments")) {
    rows.push(["SCA_EXPERIMENTS", "experiment source", folders.experiments]);
  }
  if (meta.buildCopy) {
    rows.push(["SCA_BUILD", "build copy", meta.buildCopy]);
  }
  if (meta.buildVulnerabilities) {
    rows.push([
      "SCA_VULNERABILITIES",
      null,
      counted(meta.buildVulnerabilities),
    ]);
  }
  if (meta.buildOutput) {
    rows.push([
      "LLM_BUILD_OUTPUT",
      displayLine(path.basename(meta.buildOutput)),
      meta.buildOutput,
    ]);
  }
  if (meta.buildResult) {
    rows.push(["LLM_BUILD_RESULT", null, meta.buildResult]);
  }
  if (meta.buildOutput && meta.buildMatch) {
    rows.push(["LLM_BUILD_XPI_MATCH", null, meta.buildMatch]);
  }
  if (meta.rescuedVulnerabilities) {
    rows.push([
      "LLM_RESCUED_VULNERABILITIES",
      null,
      counted(meta.rescuedVulnerabilities),
    ]);
  }
  if (meta.summaryFile) {
    rows.push(["ADDON_SUMMARY_REPORT", "summary.md", meta.summaryFile]);
  }
  if (meta.reportFile) {
    rows.push(["REVIEW_REPORT", "review.md", meta.reportFile]);
  }
  // Only for the block handed over before the ask section, where the reviewer needs the
  // add-on's review page on ATN: where a listing was read, last, labelled by its address.
  if (reviewPage && meta.reviewUrl) {
    rows.push(["ATN_URL", displayLine(meta.reviewUrl), meta.reviewUrl]);
  }
  return rows.map(([name, text, target]) =>
    text === null
      ? `* ${name}: ${displayLine(target)}`
      : `* ${name}: [${text}](${displayPath(target)})`
  );
}

/**
 * Found Issues: one numbered entry per distinct message - the response printed
 * VERBATIM, then its "- file:line" locations. Grouped by severity under
 * registry-defined headings (numbering continuous across the severity groups) when
 * headings are supplied, otherwise a single flat list. The entries and their order are
 * read off the sequence, never decided here (src/report/order.js).
 *
 * A registry-owned verdict preamble opens the section: with no findings it is
 * the whole body (`verdictIntros.none`). With findings it is `rejected` (any error),
 * `hold` (a hold and no error) or `feedback` (warnings/info only), glued to the FIRST
 * severity heading - one space, no blank line - and printed verbatim (no
 * rewrap), like the findings below it.
 * @param {import("./order.js").OrderedItem[]} items  The findings half of the ordered
 *   sequence (src/report/order.js), which owns the order, the grouping and the numbers.
 * @param {Record<string, string>} [issueHeadings]
 * @param {Record<string, string>} [verdictIntros]
 * @param {(f: import("./finding.js").Finding) => string} [labelOf]  Artifact label
 *   ([XPI]/[SCA]) for a finding's file:line, "" when none (see reviewBodyLines).
 * @param {import("../lib/enum.js").ReviewMode} [mode]  The review mode. SCA appends the
 *   label legend footer.
 * @returns {string[]}
 */
function issuesLines(
  items,
  issueHeadings,
  verdictIntros,
  labelOf,
  mode,
  earlyExit
) {
  return [
    ...section(SECTION_TITLES.issues),
    ...issuesBodyLines(
      items,
      issueHeadings,
      verdictIntros,
      labelOf,
      mode,
      earlyExit
    ),
  ];
}

/**
 * The developer's text with its angle brackets squared off, which is the last thing done to
 * it either way it is produced.
 *
 * This document is read as MARKUP at least once: the reviewer opens the .md the loop writes,
 * and pastes it into a response box that renders it. A `<` there opens a tag, and the ones
 * whose content is not text - `<template>`, `<script>` - swallow everything after them, so a
 * rejection can arrive with its reasons missing and nothing to say they were cut. That has
 * happened to real reports.
 *
 * Applied to the finished body rather than to either SOURCE of the text, because both sources
 * produce it: a response is ours to write, `<all_urls>` is the submission's to declare, and
 * neither can be trusted to stay bracket-free. Squared off rather than escaped, because the
 * same string is read in a terminal and pasted into a box that may render nothing - `&lt;` is
 * wrong in both of those, and `[all_urls]` is wrong in none of them.
 *
 * NOT applied to the JSON report (which is a machine contract - `item` keeps the token the
 * manifest.json wrote), to a path (which the reader copies back - displayPath alters nothing), or
 * to the to-do sections (which reach a terminal and an agent, never this document).
 *
 * Also NOT the last word for a version-range spec: unsupported-dependency,
 * xpi-lock-file-missing and xpi-lock-file-invalid pre-empt this by
 * running their own `item` through utf8ComparisonSigns (src/lib/util.js) before it ever
 * reaches here, so `>=4.17.0 <5.0.0` reads as `≥4.17.0 ＜5.0.0` rather than the unreadable
 * `]=4.17.0 [5.0.0` this function alone would produce - a comparison operator has to stay
 * visually recognizable to mean anything, unlike the free-form text this function handles.
 * @param {string[]} lines
 * @returns {string[]}
 */
function squared(lines) {
  // An ANSI colour escape is `\x1b[90m` - no angle bracket, so the tints already in these
  // lines pass through untouched.
  return lines.map((line) => line.replace(/</g, "[").replace(/>/g, "]"));
}

/**
 * The same section WITHOUT its header: the text a developer receives.
 *
 * Split out because the review loop hands this to the reviewer to paste into the response
 * box, where `── Found Issues ──` is the linter's chrome rather than anything the developer
 * needs. Everything below the header stays - the verdict preamble, the severity headings,
 * the numbered entries, the artifact legend and the pointer at this tool - because all of
 * it is addressed to the developer and all of it is sent today.
 * @param {import("./order.js").OrderedItem[]} items
 * @param {Record<string, string>} [issueHeadings]
 * @param {Record<string, string>} [verdictIntros]
 * @param {(f: import("./finding.js").Finding) => string} [labelOf]
 * @param {import("../lib/enum.js").ReviewMode} [mode]
 * @param {?{intro: string, reasons: {id: string, text: string}[]}} [earlyExit]  Why the review was aborted,
 *   when it was. Rendered after the findings, just above the tool pointer, so the reason the
 *   text is incomplete closes the developer's text - and rendered here rather than by each caller, because this body is the developer's
 *   text in both places it is produced: under Found Issues in the terminal, and in the
 *   slot the review loop's last prompt hands over.
 * @returns {string[]}
 */
export function issuesBodyLines(
  items,
  issueHeadings,
  verdictIntros,
  labelOf,
  mode,
  earlyExit
) {
  const out = [];
  const intros = verdictIntros ?? {};
  const issues = items.map((x) => x.target);
  if (issues.length === 0) {
    out.push(intros.none ?? "The automated review did not find any issues.");
    return finished(out, earlyExit);
  }
  const intro = intros[verdictKey(issues)];
  let n = 0;
  let band = null;
  for (const entry of entriesOf(items)) {
    if (issueHeadings) {
      if (entry.section !== band) {
        band = entry.section;
        const tint = SEV_COLOR[band] ?? identity;
        out.push("");
        const heading = issueHeadings[band];
        const text = n === 0 && intro ? `${intro} ${heading ?? ""}` : heading;
        if (text) {
          // Verbatim, like the findings: no 80-column rewrap. The registry owns
          // the intro/heading wording on one line. Any authored break is kept.
          out.push(...text.split("\n").map(tint));
        }
      }
      out.push("");
    } else if (n > 0) {
      out.push(""); // blank line between entries
    }
    out.push(...renderGroup(++n, entry, labelOf));
  }
  // In an SCA review a finding's file:line is prefixed with the artifact it lives in,
  // and a legend explains the labels. XPI reviews (one artifact) omit it.
  if (mode?.sca) {
    out.push("");
    out.push(grey("[XPI] = source file in the submitted XPI"));
    out.push(grey("[SCA] = source file in the submitted source code archive"));
  }
  return finished(out, earlyExit);
}

/**
 * The developer's text finished: the body, the abort lines when the review was aborted, then
 * the pointer at this tool, all squared off. Every report ends on the pointer, a clean one
 * too, because the developer can run this same review before submitting the next version.
 * @param {string[]} out  The body: the verdict, the findings and the legend.
 * @param {?{intro: string, reasons: {id: string, text: string}[]}} [earlyExit]
 * @returns {string[]}
 */
function finished(out, earlyExit) {
  return squared([
    ...out,
    ...earlyExitLines(earlyExit),
    "",
    grey("You can run an automated review yourself before submitting:"),
    grey("https://github.com/thunderbird/webext-linter"),
  ]);
}

/**
 * The closing block of a review that was ABORTED: the authored line, then one bullet per
 * reason. Empty for a review that ran to the end, which is what lets every caller render
 * it unconditionally.
 *
 * The reasons arrive already deduplicated and ordered (src/report/early-exit.js). This
 * only draws them. Uncoloured, unlike the legend and the tool pointer around it: those are
 * the linter's chrome around the developer's text, and this is part of the text.
 * @param {?{intro: string, reasons: {id: string, text: string}[]}} [earlyExit]
 * @returns {string[]}
 */
export function earlyExitLines(earlyExit) {
  const reasons = earlyExit?.reasons ?? [];
  if (!reasons.length || !earlyExit.intro) {
    return [];
  }
  // The ids are for the JSON report's readers. A person reads the texts.
  return ["", earlyExit.intro, ...reasons.map((r) => `- ${r.text}`)];
}

/**
 * Cut an ordered sequence into the entries it prints: a run of consecutive items
 * sharing an entry key. The sequence already decided the order, the grouping and the
 * numbering (src/report/order.js), so this only finds the boundaries - there is no
 * second opinion here about what goes where.
 * @param {import("./order.js").OrderedItem[]} items
 * @returns {{key: string, section: string, members: object[],
 *   shown: {target: object, collapsed: number}[], withheld: number}[]}
 *   `shown` carries the ORDERED items, not the bare targets: a line has to print the
 *   count of what it stands for, and that count was decided with the rest of the
 *   sequence rather than here.
 */
function entriesOf(items) {
  const out = [];
  for (const item of items) {
    const last = out.at(-1);
    if (last && last.key === item.entry && last.section === item.section) {
      last.members.push(item.target);
      if (item.shown) {
        last.shown.push(item);
      } else if (!item.folded) {
        // A case folded into another's line is not "withheld": the line standing for it
        // says so itself, and counting it here too would report it twice.
        last.withheld++;
      }
      continue;
    }
    out.push({
      key: item.entry,
      section: item.section,
      members: [item.target],
      shown: item.shown ? [item] : [],
      withheld: item.shown || item.folded ? 0 : 1,
    });
  }
  return out;
}

/**
 * The locus lines of one entry: ` - file:line` (with the artifact label and any
 * per-locus hint) for each item the sequence shows, then an "and N more" marker
 * standing for the ones it withheld. Shared by the Found Issues entries and the to-do
 * sections. What is shown and what is withheld was decided in src/report/order.js - the
 * cap is not applied a second time here, because a second opinion about it is how what
 * prints and what is asked would come apart.
 * A line standing for cases of the same subject elsewhere says how many, because "this
 * host, and others like it" and "this host, in two more files" are different facts and a
 * reader cannot tell them apart from the entry alone. Counted in order.js, printed here.
 * @param {{shown: {target: object, collapsed: number}[], withheld: number}} entry
 * @param {(x: object) => string} [labelOf]  Artifact label prefix (SCA only).
 * @returns {string[]}
 */
function renderLocusList(entry, labelOf) {
  const lines = [];
  for (const { target, collapsed } of entry.shown) {
    if (hasLocus(target)) {
      // A reviewer's answer can be a LIST, and locationLine keeps their lines when the
      // answer is all this case has. Each becomes an item of its own here, which is what
      // they wrote it as - and is a single line for everything else, which is what every
      // other locus is.
      const own = locationLine(target, labelOf?.(target)).split("\n");
      // On the LAST of them, so a multi-line answer reads as one case with a count at
      // its end rather than a count buried inside it.
      if (collapsed) {
        own[own.length - 1] += ` (+${collapsed} elsewhere)`;
      }
      for (const line of own) {
        lines.push(` - ${line}`);
      }
    }
  }
  if (entry.withheld) {
    lines.push(excludedMarker(entry.withheld));
  }
  return lines;
}

/**
 * Render one Issues entry: the shared registry response VERBATIM (no 80-column
 * rewrap, no hanging indent - a long line runs off, and the registry's own
 * break before "Read more:" lands at column 0), then one location line per finding that
 * HAS one (see hasLocus - an entry whose subject is the submission as a whole has none,
 * and renders as the message alone). The locus has up to two parts: `locationLine`
 * surfaces the SUBJECT (`item`) after "file:line" when the message did not name it
 * (`listItem`), then the DETAIL (`hint`) is appended after " - ", and a reviewer's
 * `note` closes the line in parentheses - so a finding with all of them renders
 * "file:line - item - hint (note)". Manual review still wraps - see manualSection.
 * @param {number} n  1-based entry number.
 * @param {{key: string, members: import("./finding.js").Finding[], shown: object[],
 *   withheld: number}} entry  One grouped entry - its members all share a message, and
 *   the first speaks for the group.
 * @param {(f: import("./finding.js").Finding) => string} [labelOf]  Artifact label.
 * @returns {string[]}
 */
function renderGroup(n, entry, labelOf) {
  const [first, ...rest] = entry.members[0].message.split("\n");
  const lines = [`${n}) ${first}`, ...rest];
  lines.push(...renderLocusList(entry, labelOf));
  // Tint the whole entry by severity (error red, warning yellow) - a no-op
  // unless the CLI enabled color. Each line is tinted on its own, so the color
  // resets per line rather than running on into the next.
  const tint = SEV_COLOR[entry.members[0].severity] ?? identity;
  return lines.map(tint);
}

/**
 * The capped-list marker that closes a grouped entry whose location list was
 * truncated to MAX_ENTRIES_PER_CATEGORY: a final "- ..." line standing in for
 * the omitted locations. Display only - the summary counts and JSON still see
 * every finding (see MAX_ENTRIES_PER_CATEGORY in src/config.js).
 * @param {number} n  How many locations were omitted.
 * @returns {string}
 */
function excludedMarker(n) {
  return ` - … and ${n} more, excluded from this list`;
}

/**
 * One manual-review section under `title`. Items sharing a "Title: instructions"
 * body collapse into one numbered entry (like Issues) - the body is still
 * 80-column wrapped. When the entry has a developer-facing `response`, it is
 * labelled "Suggested response:" and printed under the instructions in dim grey,
 * flush-left and verbatim (a ready-to-send block) so it does not pull focus
 * from the blue instructions. Each item that carries a locus is then listed
 * beneath as "- file:line - item", in the same grey as the response, which a
 * "Suggested verdict:" line precedes when the check declares a band. Standalone
 * reminders (no locus) carry no list. Returns [] when there are no items, so an
 * absent section prints nothing.
 * @param {import("./finding.js").ManualItem[]} items
 * @param {string} title  Section heading, e.g. "Extended Manual Review".
 * @param {(s: string) => string} [accent]  Color for the heading and the numbers.
 * @param {(f: import("./finding.js").Finding) => string} [labelOf]  Artifact label.
 * @returns {string[]}
 */
function manualSection(items, title, accent = blue, labelOf) {
  if (!items.length) {
    return [];
  }
  const out = section(title);
  out.push("");
  // A manual-review section is all manual work, so it is all the section's accent
  // color (a no-op unless color is enabled) - Extended uses a vivid cyan, distinct
  // from Standard's blue, so the two are easy to tell apart. Each line is tinted on
  // its own, so the color resets per line.
  out.push(accent(TODO_LEAD));
  let n = 0;
  for (const entry of entriesOf(items)) {
    const group = entry.members;
    const body = manualBody(group[0]);
    out.push("");
    // The reviewer-facing instructions (the section's accent, 80-col wrapped).
    out.push(...wrapText(`${++n}) ${body}`).map(accent));
    // The band a reported case lands in, above the response so its weight is known
    // before the text is sent. Absent for a check that produces no finding either way.
    const verdict = group[0].verdict;
    if (verdict) {
      out.push(grey(`Suggested verdict: ${verdict}`));
    }
    // Shared across the group, so taken from the first item, verbatim like the Found
    // Issues responses (a ready-to-send block).
    const response = group[0].response;
    if (response) {
      const lines = response.split("\n");
      lines[0] = `Suggested response: ${lines[0]}`;
      for (const line of lines) {
        out.push(grey(line));
      }
    }
    // List a locus only when there is one (escalated items). Standalone
    // reminders have no file/item and render as the wrapped body alone. The
    // list is display-capped like Issues (see renderGroup). Tinted in the same
    // grey as the response (not the instructions' blue), so it reads as detail.
    out.push(...renderLocusList(entry, labelOf).map(grey));
  }
  return out;
}

/**
 * The Standard Code Review section: the sweeps carried by every submission - the bare
 * class of code each check cannot detect for itself.
 *
 * Unlike every other section here this one lists SWEEPS, not cases, and it is printed
 * whether or not any of them found something: a check that found nothing is exactly the
 * one whose blind spot is worth reading. It carries no locus and takes no verdict - what
 * a sweep finds is filed as a finding of the named check, not as an answer to this.
 *
 * The same text each sweep agent's request carries, so the reviewer reading this page
 * and the agent doing the reading are told the same thing in the same words.
 *
 * Blue, like Standard Manual Review and unlike the vivid cyan of the extended sections:
 * the colour says which pair a section belongs to - the standing review, or the part
 * raised by this submission.
 * Each item names the FOLDER its sweep is about, because a sweep is locked onto one
 * tree and a source review has two.
 * @param {?{items: object[]}} sweep
 * @param {Record<string, ?string>} trees  This review's trees by artifact
 *   (artifactRoots), for the folder each item sends its reader into.
 * @returns {string[]}
 */
function preSweepSection(sweep, trees) {
  if (!sweep?.items?.length) {
    return [];
  }
  const out = section(SECTION_TITLES.preSweep);
  out.push("");
  out.push(blue(TODO_LEAD));
  for (const entry of sweep.items) {
    out.push("");
    // Laid out exactly like a manual-review entry (manualBody): "N) title: body", with
    // the authored newlines collapsed so the item re-wraps to the report's width instead
    // of keeping the yaml's. The check id and its band are NOT repeated here - the agent
    // reads them as fields of the entry, and the title already says which check this
    // is in the words the rest of the report uses.
    const body = entry.instruction.replace(/\s+/g, " ").trim();
    // Numbered by the item's own LABEL, not by a counter of its own. That number is what
    // the sweep agent is asked about and answers by (src/report/sweep-files.js), so a
    // reviewer reading this page and an agent reading its request are looking at the same
    // list under the same numbers - counted twice they would agree until the day one of
    // the two lists dropped an item.
    out.push(...wrapText(`${entry.label}) ${entry.title}: ${body}`).map(blue));
    // WHICH TREE to search, as a path and never as a name. A sweep is a request about
    // exactly one artifact - what it finds is stamped with that one - and a source review
    // has two trees open at once, so a reader told to search "the submission" answers
    // about whichever they happened to open. Printing XPI_ROOT here instead would leave
    // them resolving a reference before they could start. Printed in an XPI review too,
    // where there is only one tree: a folder to open costs the reader nothing to read,
    // and an instruction whose scope appears only sometimes is one they have to notice.
    out.push(grey(`Sweep: ${displayPath(trees[entry.artifact])}`));
    // The band and the wording a find would carry, laid out exactly as a manual-review
    // entry lays them out: this section asks the same kind of question, so it should
    // answer the same question a reviewer asks of one - if I find this, what happens,
    // and what does the developer read? A swept case is worded from this same text.
    if (entry.severity) {
      out.push(grey(`Suggested verdict: ${entry.severity}`));
    }
    if (entry.response) {
      const lines = entry.response.split("\n");
      lines[0] = `Suggested response: ${lines[0]}`;
      for (const line of lines) {
        out.push(grey(line));
      }
    }
  }
  return out;
}

/**
 * Summary: issue counts by severity plus one count per to-do section, in the body's
 * section order (the two extended sections, then the two standard ones - which every
 * submission gets unless the review was aborted early, src/report/early-exit.js).
 * @param {import("./finding.js").Finding[]} issues
 * @param {import("./finding.js").ManualItem[]} [manual]
 * @param {?object} [preSweep]  The blind-spot sweep this review carries, counted with the
 *   to-do items, null when the review has none to run.
 * @returns {string[]}
 */
export function summaryLines(issues, manual = [], preSweep = null) {
  return [
    ...section("Summary"),
    "",
    ...summaryBodyLines(issues, manual, preSweep),
  ];
}

/**
 * The same counts WITHOUT the `── Summary ──` header, for the review loop, which titles
 * the block itself.
 * @param {import("./finding.js").Finding[]} issues
 * @param {object[]} [manual]
 * @param {?{items: object[]}} [preSweep]
 * @returns {string[]}
 */
export function summaryBodyLines(issues, manual = [], preSweep = null) {
  return tallyLines(issues, bucketCounts(manual), preSweep);
}

/**
 * The counts, on three lines: what the review FOUND, then what it raised about this
 * submission in particular, then what it carries for every submission. One run-on line
 * reads as a first number followed by noise, and the three groups are three different
 * questions about the review.
 *
 * "item(s)", not "step(s)": each one is a thing listed in a section above, and a reader
 * comparing the tally to those sections is counting entries, not actions.
 * @param {import("./finding.js").Finding[]} issues
 * @param {{code: number, manual: number, standard: number}} counts
 * @param {?{items: object[]}} [preSweep]
 * @returns {string[]}
 */
function tallyLines(issues, counts, preSweep = null) {
  const c = tally(issues);
  // What the section actually lists: it numbers its entries 1..N, so the tally counts
  // them. That the reader answers all of them in one pass is how the sweep is RUN, not
  // how much is on the page.
  const sweep = preSweep?.items?.length ?? 0;
  return [
    `${c.error} error(s), ${c.hold} hold, ${c.warning} warning(s), ${c.info} info,`,
    `${counts.code} extended code review item(s), ` +
      `${counts.manual} extended manual review item(s),`,
    `${sweep} standard code review item(s), ` +
      `${counts.standard} standard manual review item(s)`,
  ];
}

/**
 * How many to-dos fall in each of the three sections, for the Summary tally. Counted
 * off the same ordered sequence the sections are printed from, so the tally and the
 * lists above it cannot disagree about which section an item is in.
 * @param {import("./finding.js").ManualItem[]} manual
 * @returns {{code: number, manual: number, standard: number}}
 */
function bucketCounts(manual) {
  const ordered = orderReview([], manual);
  const count = (section) =>
    ordered.filter((x) => x.section === section).length;
  return {
    code: count("code"),
    manual: count("extendedManual"),
    standard: count("standard"),
  };
}

/**
 * The source folders as the machine output names them: the copy of the submitted source, the
 * rescued copy where the review read one, and the package root and the Experiment folder inside
 * the copy it read. Which copy that was shows as `rescued` being there, the way the details
 * show it as SCA_RESCUED.
 * @param {import("../addon/package-root.js").ScaFolders} folders
 * @returns {Record<string, string>}
 */
function publicFolders({ source, used, ...inside }) {
  return Object.fromEntries(
    Object.entries({
      source,
      ...(used === source ? {} : { rescued: used }),
      ...inside,
    }).map(([key, folder]) => [key, displayPath(folder)])
  );
}

/**
 * Render the review result as JSON.
 *
 * @param {ReviewResult} review
 * @returns {string}
 */
export function formatJson(review) {
  // The manual-review to-do list is human-only, not machine-verifiable, so it is
  // dropped from JSON (ATN consumes this for auto-verification). The pre-sweep list goes for
  // the same reason and a sharper one: it is an instruction TO A READER, not a statement
  // about the add-on, so it says nothing this document is for. What a sweep finds does
  // reach here - as a finding of the check that owns it, indistinguishable from one the
  // scan made itself, which is the point.
  const { manualReview: _omitted, preSweep: _sweeps, ...rawMeta } = review.meta;
  // Guarded like the findings below, and for the reason stated there: a consumer may PRINT
  // any of this. Every string here is a value a reader copies back - a path, a branch, a
  // version - and one of them, manifestVersion, is read straight from the submission. The
  // type test IS the rule: a number cannot carry a control character, and the case this
  // exists for is a manifest whose manifest_version is a string.
  const meta = Object.fromEntries(
    Object.entries(rawMeta).map(([key, value]) => [
      key,
      typeof value === "string"
        ? displayPath(value)
        : key === "scaFolders"
          ? publicFolders(value)
          : value,
    ])
  );
  const issues = review.findings;
  // `data` (template-resolution input, baked into `message`), `listItem` and `collapse`
  // (text-layout flags) and `llmVerification` (the loop's routing) are internal, so they are
  // dropped from the machine output.
  // Consumed by tooling rather than a terminal, but a consumer may print it, so the
  // submission-derived fields carry no more than the text report shows.
  const publicFindings = sortFindings(issues).map(
    ({
      data: _d,
      listItem: _li,
      collapse: _c,
      llmVerification: _v,
      note,
      ...f
    }) => ({
      ...f,
      ...(f.file == null ? {} : { file: displayLine(f.file) }),
      ...(f.item == null ? {} : { item: displayLine(f.item) }),
      ...(f.hint == null ? {} : { hint: displayLine(f.hint) }),
      // `artifact` rides the spread above, and finding() refuses one without it, so it is
      // always present - which is the contract for a machine reader: two findings on the
      // same relative path have no other way to be told apart, and a key that comes and
      // goes is one the consumer has to special-case. The text report shows it only where
      // there are two artifacts to confuse, but a machine has no such luxury.
      // A reviewer's note only when there is one: every other finding's document is
      // the shape it always was.
      ...(note == null ? {} : { note: displayLine(note) }),
    })
  );
  // JSON.stringify escapes every control character, but leaves format characters (a bidi
  // override) and the line separators raw. Escaped here, losslessly, so the terminal's guard
  // (src/util/log.js) finds nothing to replace in a JSON document and its values survive.
  return JSON.stringify(
    {
      meta,
      summary: { ...tally(issues), byRule: countByRule(issues) },
      findings: publicFindings,
    },
    null,
    2
  ).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    // Per UTF-16 unit, so an astral character becomes the surrogate pair JSON spells it as.
    [...Array(c.length).keys()]
      .map(
        (i) =>
          `\\u${c.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`
      )
      .join("")
  );
}

/**
 * The artifact label ([XPI]/[SCA]) for one finding/manual item's file:line - "" in an
 * XPI review (one artifact). Applied wherever locationLine renders a locus, and by the
 * verdict enumeration, so an item's reference string is the line the report printed.
 *
 * It READS the artifact the item carries rather than working one out: that was settled
 * when the holder minted its locus (src/addon/load.js `at`), and a second answer here
 * could differ from it.
 * @param {import("../lib/enum.js").ReviewMode} [mode]
 * @returns {(x: object) => string}
 */
export function locusLabeler(mode) {
  return (f) => artifactLabel({ artifact: f.artifact, mode });
}

/**
 * Return a titled section header preceded by a blank line.
 *
 * @param {string} title
 * @returns {string[]}
 */
function section(title) {
  return ["", `── ${title} ──`];
}

/**
 * The whole location line listed under an Issue: the path ("file:line", ":line" only
 * when a line is known), then the finding's identifier when its message did not consume
 * it (`listItem`), then the supplementary detail (`hint`) - each joined by " - ". With no
 * path at all whichever of those exists leads instead, and hasLocus guarantees at least one
 * does, so there is nothing to stand in for.
 *
 * A reviewer's `note` closes the line in PARENTHESES rather than after another " - ":
 * every other part is a short phrase, a note is a sentence a person typed, and a viewer
 * wrapping the line would make a dash-joined sentence read as a location of its own. It is
 * collapsed to one line there, because it shares that line.
 *
 * With nothing before it the note IS the location, and then the reviewer's own lines are
 * kept: they answered a check that asked what they found, and a list of findings is a
 * list. The caller splits on them (renderLocusList), so each becomes a location line.
 *
 * A segment equal to one already on the line is DROPPED rather than printed twice. A
 * check whose subject is its own locus repeats the path otherwise - an untrusted library
 * with no identified name falls back to its path, and the line read
 * "lib/x.js - lib/x.js - <source>". The guard lives here, not in the rules, so no rule
 * can reintroduce it and none has to know that its subject might BE the locus. The
 * finding still carries both fields: this decides what is printed, not what is recorded,
 * so the JSON report carries both.
 *
 * In an SCA review a `[XPI] `/`[SCA] ` artifact label prefixes the file (only when
 * there is a file - an item-only locus names no path to disambiguate).
 * @param {import("./finding.js").Finding} f
 * @param {string} [label]  Artifact label ("XPI"/"SCA"), or "" for none.
 * @returns {string}
 */
export function locationLine(f, label = "") {
  // The path comes from an archive entry name, and the item and hint from the
  // submission, so all three are made safe to show. The label is ours.
  const file = f.file ? displayLine(f.file) : null;
  const where = file
    ? `${label ? `[${label}] ` : ""}${file}${f.loc?.line != null ? `:${f.loc.line}` : ""}`
    : null;
  // Compared against the bare path, not `where`: the label and :line are ours, and it is
  // the path a subject repeats.
  const seen = new Set(file ? [file] : []);
  const segments = where ? [where] : [];
  for (const value of [f.listItem ? f.item : null, f.hint]) {
    const text = value == null ? "" : displayLine(value);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    segments.push(text);
  }
  const line = segments.join(" - ");
  // Last, after everything the linter knows about the location: the line reads as the
  // case first and what a person added about it second.
  // A note that ANNOTATES a location is a phrase and shares that line, so it is collapsed
  // into one. A note that IS the location keeps the reviewer's lines, and the caller gives
  // each one its own bullet.
  const note = f.note == null ? "" : f.note;
  if (!note || seen.has(note)) {
    return line;
  }
  return line ? `${line} (${displayLine(note)})` : note;
}

/**
 * The question ONE manual-review item is put to the reviewer as, for the entry
 * --llm-review writes (src/report/items.js): the check's title in brackets, its
 * instructions, and the case it is about in parentheses.
 *
 * Composed here rather than by whoever reads that file, for the reason every other
 * user-facing string in this review is: the wording is the linter's, and a reader
 * assembling it from the parts assembles it differently each time. It is the report's
 * own entry body in a different frame - the same collapsed instructions (manualBody) and
 * the same locationLine, artifact label and all - so a question and the settled report
 * name one case in one set of words.
 *
 * The words are the coupling, not the page: past the per-entry display cap the report
 * prints "and N more" where that location line would have been, while the item file
 * carries every case and so asks about every one of them.
 *
 * The report collapses repeats of a check into a single entry with a list of locations,
 * but the questions do not. Each case is settled on its own and carries its own verdict, so
 * the locus is what tells two questions of one check apart, and it is the only part of a
 * question quoted from the submission.
 * @param {import("./finding.js").ManualItem} m
 * @param {(x: object) => string} [labelOf]  Artifact label ([XPI]/[SCA]) for the locus.
 * @returns {string}
 */
export function manualQuestion(m, labelOf) {
  const body = `[${m.title}] ${collapseBody(m.instructions)}`.trim();
  // A standard by-hand check names no file and no subject, and empty parentheses would say
  // it does.
  const locus = hasLocus(m) ? locationLine(m, labelOf?.(m)) : "";
  return locus ? `${body} (${locus})` : body;
}

/**
 * Count findings by severity.
 *
 * @param {import("./finding.js").Finding[]} findings
 * @returns {{error: number, hold: number, warning: number, info: number}}
 */
function tally(findings) {
  // Keyed off the one severity ordering, so a new band is counted the day it exists
  // rather than silently missing from the tally and the JSON summary.
  const counts = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0]));
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  }
  return counts;
}

/**
 * Render the review result in the requested format.
 *
 * @param {ReviewResult} review
 * @param {"text"|"json"} format
 * @returns {string}
 */
export function formatReview(review, format) {
  return format === "json" ? formatJson(review) : formatText(review);
}
