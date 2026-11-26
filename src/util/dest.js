// The naming convention for what a review puts on disk: the WORK FOLDER every file of one
// review lives in, and the bare name each of those files has inside it. One folder per
// review, so a review is something a reviewer can open, archive or delete as one thing,
// and the names inside it are the same in every review, so a prompt, a test and a person
// looking at the folder all find a file where the last one was.
//
// A command-line review always starts in the folder named here: what the submission is
// called, and the moment the review began, beside the add-on argument - no flag names
// another, and only --llm-handback names one that exists (src/cli.js). The submission's name is read back off the
// path rather than off the manifest.json, which is submission data of any shape - see
// submissionLeaf.
//
// Belongs here: the default folder, the stamp that makes it unique, the submission's name
// it is built from, the folder a rescued copy is made in, the bare names inside it
// (workPaths), and whether a folder the linter made there is still that folder
// (misplacedFolders). Does NOT belong here: writing
// anything there, or deciding which of those names a run may create (src/pipeline.js claims
// them when a review starts, and src/cli.js creates the folder a source code review is
// built and checked in).

import fs from "node:fs";
import path from "node:path";

/** A moment, spelled so it can sit in a filename: no colons, no dots. */
export function pathStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * What the submission is CALLED: the last segment of the path a run was given, without the
 * `.xpi` it was packed as.
 *
 * An unpacked submission has no extension to remove and keeps the name its folder has.
 * @param {string} p  A path, absolute or not.
 * @returns {string}  Its leaf name, never a path.
 */
export function submissionLeaf(p) {
  return path.basename(p).replace(/\.xpi$/, "");
}

/**
 * The work folder a review starts in: `<kind>-review-<name>-<stamp>`, beside the add-on
 * argument. The kind says what is reviewed, `xpi` for the XPI alone and `sca` for its
 * source code, so a reviewer tells the two apart in a listing.
 *
 * Beside it, because that is the folder the reviewer downloaded the submission into and is
 * working out of: what they are handed opens where they are looking. For an unpacked
 * submission it is the folder holding it, for the same reason, and never inside what is
 * being reviewed.
 *
 * The submission's name does not identify a review - the same file can be reviewed twice in
 * a session, and a fork carries the name of what it forked - so the run's own moment
 * separates them, and a later run does not open what an earlier one left behind.
 * Millisecond resolution, which separates reviews a person runs. Two started in the same
 * millisecond would name one folder, and the second is then refused because the folder
 * already exists (src/cli.js), rather than writing into the first.
 *
 * Escaped, though a leaf cannot contain a separator and so cannot escape a directory:
 * `My Add-on 1.0.xpi` is an ordinary name, and anything outside [A-Za-z0-9._@-] can still
 * upset a shell.
 * @param {string} addonPath  The add-on argument, absolute.
 * @param {"xpi"|"sca"} kind  What the review reviews.
 * @returns {string}
 */
export function defaultWorkFolder(addonPath, kind) {
  const name =
    `${kind}-review-${submissionLeaf(addonPath)}-${pathStamp()}`.replace(
      /[^A-Za-z0-9._@-]/g,
      "_"
    );
  return path.join(path.dirname(addonPath), name);
}

/**
 * Where one RUN of a review keeps what it caches: a dot folder in its work folder unless the
 * run names its own. Every invocation of the run - the build check's hand-backs and the
 * review - works in that one folder, so they all find the same cache. Not one of workPaths'
 * names: a run claims those afresh, while this one is there to be found again by every
 * invocation of the run.
 * @param {string} work  The work folder, absolute.
 * @param {string} [dir]  The folder the run keeps its cache in, when it names one.
 * @returns {{dir: string, osv: string, popularity: string}}  The folder, OSV's answers in it
 *   (src/vendor/osv-cache.js), and the popularity readings (src/vendor/popularity-cache.js).
 */
export function runCache(work, dir) {
  const at = dir || path.join(work, ".cache");
  return {
    dir: at,
    osv: path.join(at, "osv.json"),
    popularity: path.join(at, "popularity.json"),
  };
}

/**
 * Every name a review uses inside its work folder, as absolute paths.
 *
 * The top of the folder is what the reviewer reads: the trees, the report and what the
 * agents write for the reviewer. The files the linter and its agent pass between them to
 * run the review sit in a hidden `.review/` folder inside it, out of the reviewer's sight.
 *
 * At the top:
 * - `xpi`, the shipped add-on, extracted or copied there by the linter (src/addon/load.js),
 *   so every reader - the checks, a reviewer, an agent - reads one unpacked tree.
 * - `sca`, the source archive, extracted or copied there before the review. An INPUT to
 *   the review, never written by it.
 * - `rescued`, the build check's copy of that whole source, made where its lock needs a
 *   rescue (src/build-check/steps.js), whose package.json and lock alone the rescue changes. An
 *   input like `sca`: the review reads it when the rescue came out clean, and never writes it.
 * - `report`, the text the reviewer sends to the developer. The one document the linter
 *   writes itself (src/report/report-file.js).
 * - `summary`, where the report agent's summary report is written, and `build`, where the
 *   agent writes the build report, what building the add-on takes, in the build check. `buildIssues` is where the
 *   linter writes what the build reaches for outside the declared dependencies, as the agent
 *   handed it back in the same step.
 *   `buildCopy` is where every build of the build check runs (src/build-check/steps.js): a
 *   copy of the whole `sca` for a clean source, or of the whole `rescued` for a rescue,
 *   never the archive itself, which the reviewer and the other agents read as submitted.
 *   What that build produces lies inside it, wherever the build put it. An input like
 *   `sca`: the review never writes it.
 *
 * In `.review/`:
 * - `prepare`, the record of a folder made before the record had a mode. Only asked whether
 *   it is there: such a folder cannot be carried on (src/review/record.js).
 * - `state`, the linter's own record of the review in every mode (src/review/record.js), and
 *   `answers`, the file it hands the agent one step or phase at a time. A pass is handed back
 *   with the work folder (--llm-handback, src/cli.js), and finds both in it by these names.
 * - `sweep`, where one sweep agent's answers are written, per artifact it is asked
 *   about. The orchestrating agent writes it, from the sweep agent's reply. A FUNCTION,
 *   because how many there are is the review's answer and not this module's: an XPI
 *   review has one tree with sweeps and a source review may have two, and a fixed field
 *   here would invent a path for a tree that does not exist.
 * - `prompts`, every prompt the review printed, each saved as its own file before it is
 *   printed (src/review/issue.js), and `prompt`, one of them by its number (`01`, `02`, ...),
 *   counted on through the build check and the review loop. The printed prompt names its
 *   file, so an agent that cut the output short, or needs an earlier step, reads it there.
 * @param {string} work  The work folder, absolute.
 * @returns {{xpi: string, sca: string, rescued: string, prepare: string, state: string,
 *   answers: string,
 *   report: string, summary: string, build: string, buildIssues: string, buildCopy: string,
 *   sweep: (artifact: string) => string, prompts: string,
 *   prompt: (number: string) => string}}
 */
export function workPaths(work) {
  const at = (name) => path.join(work, name);
  const hidden = (name) => path.join(work, ".review", name);
  return {
    xpi: at("xpi"),
    sca: at("sca"),
    rescued: at("rescued"),
    prepare: hidden("prepare.json"),
    state: hidden("state.json"),
    answers: hidden("answers.json"),
    report: at("review.md"),
    summary: at("summary.md"),
    build: at("build.md"),
    buildIssues: at("build-issues.md"),
    buildCopy: at("build"),
    sweep: (artifact) =>
      hidden(`sweep-${String(artifact).toLowerCase()}.answers.json`),
    // Every prompt as printed, one file per prompt, numbered in the order they went out
    // (src/review/issue.js).
    prompts: hidden("prompts"),
    prompt: (number) => path.join(work, ".review", "prompts", `${number}.md`),
  };
}

/**
 * Which of these folders, each one the linter made in a work folder, is no longer that folder,
 * and why: gone, replaced by a symbolic link, or replaced by something that is not a folder.
 * Asked with lstat, so a link is the name it occupies and not what it may point at. The one
 * check of a folder the linter made, so the three ways it can fail read the same everywhere.
 * @param {string[]} folders  Absolute.
 * @returns {{folder: string, problem: string}[]}  In the order given, empty when all are there.
 */
export function misplacedFolders(folders) {
  return folders.flatMap((folder) => {
    const st = fs.lstatSync(folder, { throwIfNoEntry: false });
    const problem = !st
      ? "is gone"
      : st.isSymbolicLink()
        ? "is a link"
        : st.isDirectory()
          ? null
          : "is not a folder";
    return problem ? [{ folder, problem }] : [];
  });
}

/**
 * The failure of a hand-back whose work folder no longer holds the folders the linter put there
 * (misplacedFolders): not the agent's to correct, since the linter made them, so the review
 * cannot be carried on. A plain Error, which the CLI reports as the tool's failure (exit 2).
 * @param {string} work  The work folder, absolute.
 * @param {{folder: string, problem: string}[]} misplaced  Not empty.
 * @returns {Error}
 */
export function misplacedFoldersError(work, misplaced) {
  const listed = misplaced
    .map(({ folder, problem }) => `${path.relative(work, folder)}/ ${problem}`)
    .join(", ");
  return new Error(
    `The work folder "${work}" no longer holds the folders the linter put there for this ` +
      `review: ${listed}. It cannot be carried on. Start the review again from the submission.`
  );
}
