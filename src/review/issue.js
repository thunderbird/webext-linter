// ISSUING A PROMPT: the two acts every prompt of a review goes out by, each coded once.
//
// "issue a hand-back prompt" writes the record, then the answers file the agent fills in, then
// saves and prints the prompt, so a prompt never names a file that is not written yet. It
// issues experiment-folder, analyze and every later build check step, every phase of the
// review loop and the restart prompt. "issue the closing prompt" writes review.md and the
// record at the close, then prints the verdicts applied, and saves and prints the closing
// prompt.
//
// Every prompt is saved as its own numbered file in the work folder (.review/prompts/, counted
// on through the build check and the review loop) before it is printed, and its first and last
// line name that file: an agent that cut the output short, or needs an earlier step, reads it
// there. Both print with writeToStdout: a prompt is a whole document. What differs stays with
// the caller: it builds the record and the lines, writes review.md first where a hand-back
// prompt needs it, and hands the exit code to exit handling after the call. Exit handling also
// reads whether this run issued a hand-back prompt (handbackIssued), since a run that did
// exits 0.
//
// Belongs here: the order of the writes and the print. Does NOT belong here: what the record
// holds (src/review/record.js), what a prompt says (src/report/format.js and the registry), or
// which prompt goes out (src/report/loop.js, src/build-check/steps.js, src/cli.js).

import fs from "node:fs";
import { writeRecord } from "./record.js";
import { reviewFile, writeReviewFile } from "../report/handback.js";
import { writeReportFile } from "../report/report-file.js";
import { workPaths } from "../util/dest.js";
import { writeToStdout } from "../util/log.js";

// Whether this run issued a hand-back prompt. A run issues at most one review's prompts, and
// the process ends with it.
let issuedHandback = false;

/**
 * Whether this run issued a hand-back prompt, which leaves the review unfinished: the agent
 * answers it with a hand-back.
 * @returns {boolean}
 */
export function handbackIssued() {
  return issuedHandback;
}

/**
 * The number the next prompt of this work folder is saved under: one more than the highest
 * already there, three digits, so the files list in the order they went out.
 * @param {string} work
 * @returns {string}
 */
function nextPromptNumber(work) {
  const folder = workPaths(work).prompts;
  const taken = fs.existsSync(folder)
    ? fs
        .readdirSync(folder)
        .map((name) => /^(\d+)\.md$/.exec(name)?.[1])
        .filter(Boolean)
        .map(Number)
    : [];
  return String(Math.max(0, ...taken) + 1).padStart(3, "0");
}

/**
 * Save a prompt as its own numbered file in the work folder, then print it: its first line
 * naming the file, its lines, its last line naming the file again, and the blank line that
 * ends it. The file holds exactly what is printed, and is written first, so a printed name
 * always points at a file that is there. One line at each end, because a filter keeps one
 * end or the other.
 * @param {string} work  The work folder.
 * @param {string[]} lines
 * @param {import("../checks/registry.js").Registry} registry
 */
function printPrompt(work, lines, registry) {
  const number = nextPromptNumber(work);
  const file = workPaths(work).prompt(number);
  const saved = registry.llmPhases().saved(number, file);
  const text = [saved.first, "", ...lines, "", saved.last]
    .map((line) => `${line}\n`)
    .join("");
  fs.mkdirSync(workPaths(work).prompts, { recursive: true });
  fs.writeFileSync(file, text);
  writeToStdout(text);
  writeToStdout("\n");
}

/**
 * Issue a hand-back prompt: the record written (atomic), then the answers file with the
 * entries the agent answers - none where the step asks nothing - then the prompt printed.
 * @param {string} work  The work folder.
 * @param {object} record  At the step or phase the prompt is for.
 * @param {object[]} entries  What the agent answers.
 * @param {string[]} lines  The prompt.
 * @param {import("../checks/registry.js").Registry} registry  For the lines naming the
 *   prompt's saved file.
 * @returns {object}  The record as written.
 */
export function issueHandbackPrompt(work, record, entries, lines, registry) {
  const written = writeRecord(work, record);
  writeReviewFile(workPaths(work).answers, reviewFile(entries));
  printPrompt(work, lines, registry);
  issuedHandback = true;
  return written;
}

/**
 * Issue the closing prompt: review.md written from the settled review at its fixed path, the
 * record written at the close (atomic), so every later hand-back is refused, then what the
 * verdicts did - this tool's note to whoever ran the command, printed before the prompt so it
 * cannot be copied along with it - and the closing prompt printed.
 * @param {string} work  The work folder.
 * @param {import("./settle.js").SettledReview} settled
 * @param {object} record  In mode review, at the close.
 * @param {string[]} lines  The closing prompt.
 * @param {import("../checks/registry.js").Registry} registry  For the lines naming the
 *   prompt's saved file.
 * @returns {object}  The record as written.
 */
export function issueClosingPrompt(work, settled, record, lines, registry) {
  writeReportFile(workPaths(work).report, settled.report);
  const written = writeRecord(work, record);
  if (settled.applied.length) {
    writeToStdout(
      `Applied ${settled.applied.length} verdict(s): ${settled.applied.join(", ")}\n\n`
    );
  }
  printPrompt(work, lines, registry);
  return written;
}
