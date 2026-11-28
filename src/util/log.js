import { displayTerminal, displayText } from "./text.js";
import { applyColor } from "./color.js";
// Minimal logger for the tool's own output, on two streams - and the one door to them.
// Every write to stdout or stderr passes write() below: the terminal guard removes every
// control character from every source (src/util/text.js displayTerminal), and only then
// does applyColor turn this run's colour markers into escape codes. So no text - the
// submission's, a library's error message, our own - reaches the terminal with a control
// character in it, whatever its caller forgot. Lint keeps the door the only one: no other
// file may write to process.stdout or process.stderr (eslint.config.js).
//
// STDOUT carries the review: the report, the --llm-review prompt, and the live "what is
// going on" feed (setup, progress, review activity) beside them. In quiet mode
// (--report-format json) none of it is emitted, so stdout carries only the JSON document.
//
// STDERR carries every message that is NOT part of the normal review - a warning that
// the run is degraded, a flag that cannot be honoured, a fatal error - and everything
// written there goes through writeToStderr. In the runs that print a prompt for an agent,
// the channel records instead of printing, and exitWith dumps the record as one block
// after everything else: an agent's harness merges both streams, so a message printed in
// place would read as part of the prompt.
//
// Belongs here: the narration feed - info, debug (verbose), progress, report, the FEED
// levels - the stderr channel (warn, writeToStderr, exitWith), writeToStdout for a whole
// document, the verbose/progress/feed/quiet/recording toggles, and the door itself.
//
// Does NOT belong here: user-facing report content (findings, summaries), which is built
// and emitted by src/report/*, or the wording of a message, which its caller owns.

let verbose = false;
let progressOn = false;
let feedOn = true;
let quiet = false;
/** @type {string[]|null} The stderr messages held back while recording, else null. */
let recorded = null;

/**
 * Enable or disable verbose logging.
 *
 * @param {boolean|undefined} v
 */
export function setVerbose(v) {
  verbose = Boolean(v);
}

/**
 * Whether a debug() line would actually be narrated, for a caller that must do
 * EXTRA WORK to produce one (rather than just format one it already has). Quiet is part of
 * the answer: --report-format json sets it independently of --verbose, and emit() drops
 * everything while it is on, so verbose alone would have such a caller pay for output
 * nobody receives.
 *
 * @returns {boolean}
 */
export function isVerbose() {
  return verbose && !quiet;
}

/**
 * Enable or disable the live progress feed (which check is running, review
 * escalations). The CLI turns it on for text runs. JSON and test runs leave it
 * off so they stay quiet.
 *
 * @param {boolean|undefined} v
 */
export function setProgress(v) {
  progressOn = Boolean(v);
}

/**
 * Enable or disable the ACTIVITY FEED - the Setup and Activity sections, the narration
 * of what the run is doing. Distinct from setProgress, which governs the narration
 * stream as a whole: the report's own sections (its header, the --llm-review prompt)
 * ride that stream too and are NOT feed, so they survive this being off.
 *
 * The CLI turns it off for --llm-review and --llm-handback, where the output exists to be
 * read or handed on, and a record of how it was produced is noise in it.
 *
 * @param {boolean|undefined} v
 */
export function setFeed(v) {
  feedOn = Boolean(v);
}

/**
 * Enable or disable quiet mode. When quiet, nothing is narrated and warn() is
 * silent - the CLI turns this on for --report-format json so stdout carries only the
 * JSON document (writeToStderr still writes).
 *
 * @param {boolean|undefined} v
 */
export function setQuiet(v) {
  quiet = Boolean(v);
}

/**
 * The feed's indentation levels, applied by emit() so callers narrate at a
 * semantic level and never hand-code spaces. SECTION headings sit at column 0
 * (── Setup ──, blank separators), STEP is one feed step ([i/total], the
 * per-check line, a reviewer-generating line), and DETAIL is a line nested under its
 * step (an investigation note, a skipped-file notice, a reviewer verdict). The
 * 6-space DETAIL width matches the `• [verdict]` findings the checks emit.
 *
 * @readonly
 * @enum {number}
 */
export const FEED = { SECTION: 0, STEP: 1, DETAIL: 2 };

// Indentation for each FEED level, indexed by its value. Owned here so the feed's
// shape lives in one place: callers pass a level, emit() maps it to spaces.
const PREFIX = ["", "  ", "      "];

/**
 * Narrate to stdout when `show`, indented for its feed level. Quiet mode (JSON)
 * emits nothing. The level's indent is prepended to the line so it sits
 * OUTSIDE any color the caller wrapped the text in (spaces are colorless).
 *
 * @param {unknown[]} args
 * @param {boolean} show
 * @param {number} [level]  A FEED value, defaults to SECTION (column 0).
 */
function emit(args, show, level = FEED.SECTION) {
  if (quiet) {
    return;
  }
  if (show) {
    write(
      process.stdout,
      `${PREFIX[level] ?? ""}${args.map(String).join(" ")}\n`
    );
  }
}

/**
 * The door: guard, then colour, then write. See the header.
 * @param {NodeJS.WritableStream} stream
 * @param {string} text
 */
function write(stream, text) {
  stream.write(applyColor(displayTerminal(text)));
}

/**
 * Write a whole document to stdout - the report, the help text, an agent prompt - exactly
 * as given, through the door. Never silenced: in quiet mode this IS what stdout carries.
 *
 * @param {string} text
 */
export function writeToStdout(text) {
  write(process.stdout, text);
}

/**
 * Narrate an informational line to the feed (stdout) - always shown (unless
 * quiet), at SECTION (column 0), and not part of the progress-gated feed.
 *
 * The loudest channel there is, so it is kept for the few things a run must say
 * whatever else is switched off - today the run banner alone. The rate gate's own
 * narration is deliberately NOT here: it goes through progress(), because --llm-review
 * switches the feed off and its output IS the document (src/util/net.js).
 *
 * @param {...unknown} args
 */
export function info(...args) {
  emit(args, true);
}

/**
 * Narrate a debug line, only when verbose is enabled: to the feed on stdout, or, in a run
 * that prints a prompt (recording), to stderr, which that run holds back and writes at exit
 * as the "Tool messages" block, so no debug line lands in the prompt an agent reads.
 *
 * @param {...unknown} args
 */
export function debug(...args) {
  if (verbose) {
    // Verbose output is where the submission is quoted most freely - a path that failed
    // to parse, a detector's diagnostic, a fetch error body. Guarded here, once, rather
    // than at each of the call sites. Newlines survive: these dumps have shape, and
    // none of them is a single line. No caller colours its text (emit's colour
    // contract is unaffected).
    const text = args.map(displayText);
    if (recorded) {
      writeToStderr(`${PREFIX[FEED.SECTION] ?? ""}${text.join(" ")}\n`);
    } else {
      emit(text, true);
    }
  }
}

/**
 * Hold stderr messages back until exit (on) or print them as they come (off). The CLI
 * turns it on for the runs that print a prompt for an agent, and nothing else in this
 * channel knows which those are.
 *
 * @param {boolean|undefined} v
 */
export function setRecording(v) {
  recorded = v ? [] : null;
}

/**
 * Write one message that is not part of the normal review to stderr - or hold it back
 * for exitWith, while recording. The caller owns its wording and newlines, and colours it
 * through the src/util/color.js wrappers.
 *
 * Never silenced by quiet mode. A message here says the run went wrong or cannot do
 * what it was asked, and JSON mode keeps stdout clean, not stderr.
 *
 * @param {string} text
 */
export function writeToStderr(text) {
  if (recorded) {
    recorded.push(text);
  } else {
    write(process.stderr, text);
  }
}

/**
 * Warn that the run is carrying on degraded - an entry the load skipped, a flag that
 * matched nothing. Indented as a DETAIL, so in a text run it sits under the feed step
 * it belongs to. Silenced by quiet mode: JSON is a machine contract, and a degraded run's
 * notice is for whoever watches it, not for the document.
 *
 * @param {...unknown} args
 */
export function warn(...args) {
  if (quiet) {
    return;
  }
  writeToStderr(`${PREFIX[FEED.DETAIL]}${args.join(" ")}\n`);
}

/**
 * End the process, after dumping whatever stderr messages were held back - as one block
 * under its own header, so a reader of the merged output sees them apart from the prompt
 * and after everything else. With nothing recorded it prints nothing: outside the
 * recording runs this is just the exit.
 *
 * Whether what a run created stays is exit handling's (src/cli.js), decided before this is
 * called: this is the one place the process ends.
 *
 * The exit waits for both streams to hand over what they still hold. A write to a pipe its
 * reader has not emptied is queued, and process.exit drops the queue: the end of a prompt -
 * its hand-back command - would be lost exactly when the reader is slow.
 *
 * @param {number} code
 */
export function exitWith(code) {
  if (recorded?.length) {
    write(process.stderr, `\n── Tool messages ──\n\n${recorded.join("")}`);
  }
  // An empty write's callback runs once everything queued before it is written, and a
  // stream with nothing queued is done already.
  let left = 2;
  const flushed = () => {
    left -= 1;
    if (left === 0) {
      process.exit(code);
    }
  };
  for (const stream of [process.stdout, process.stderr]) {
    if (stream.writableLength > 0) {
      stream.write("", flushed);
    } else {
      flushed();
    }
  }
}

/**
 * Narrate a live progress line to the feed (stdout, only when progress is
 * enabled), at its indentation level.
 *
 * @param {string} text  One formatted feed line.
 * @param {number} [level]  A FEED value, defaults to SECTION (column 0).
 */
export function progress(text, level = FEED.SECTION) {
  emit([text], progressOn && feedOn, level);
}

/**
 * Narrate a line that belongs to the REPORT rather than to the feed - its header, the
 * --llm-review prompt. Emitted with the report, and unaffected by setFeed.
 *
 * @param {string} text  One line.
 */
export function report(text) {
  emit([text], progressOn);
}
