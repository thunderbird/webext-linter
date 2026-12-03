// The CLOSED SETS the registry's keys draw their values from - the review vocabulary, as
// data. Split out of registry.js because two readers need them and neither may import the
// other: the shape schema (registry-schema.js) declares which key takes which set, while
// the semantic assertions and the orchestrator (registry.js) read them to decide and to
// route.
//
// Belongs here: the sets, the keys and names derived from them, and what each member
// means. Does NOT belong here: any rule ABOUT a value (-> registry-schema.js for shape,
// registry.js for everything semantic), or any behaviour keyed off one (-> modeEligible,
// routeCtx, runOneCheck).

import { ARTIFACT_SCA, ARTIFACT_XPI } from "../lib/artifacts.js";
import { SEVERITY } from "../report/finding.js";
import { VERB_NAMES } from "../report/verbs.js";
import { PROMPT_SKIPS } from "../config.js";

// The severity token a check entry may declare. error/warning/info are stamped
// onto every finding the check emits. "auto" instead delegates the per-finding
// severity to the check itself (it sets f.severity, defaulting to error if it
// sets none or an invalid value) - see runOneCheck. "auto" is a config-only
// token: a finding never carries it.
export const AUTO_SEVERITY = "auto";
// A check that emits no findings at all: it only ever escalates, so there is no band to
// report at. Declaring `error` there was a value nobody chose - inert (nothing is stamped)
// but pre-armed to auto-reject on the JSON upload filter the day the check gained a finding
// path. Saying `none` states the truth AND makes that day loud: runOneCheck refuses a
// finding from such a check rather than stamping one.
export const NO_SEVERITY = "none";
// A check whose findings block the review but do not reject the add-on, UNLESS the
// review already rejects it for something else - then they are one more item on that
// list. Which of the two it is depends on what every OTHER check found, so it cannot be
// decided here: like "auto" this is a config-only token, and resolveHolds settles each
// finding once, after the run (src/report/finding.js).
export const HOLD_OR_ERROR = "hold-or-error";
export const CONCRETE_SEVERITIES = new Set([
  SEVERITY.ERROR,
  SEVERITY.WARNING,
  SEVERITY.INFO,
]);

export const VALID_CHECK_SEVERITIES = new Set([
  ...CONCRETE_SEVERITIES,
  AUTO_SEVERITY,
  HOLD_OR_ERROR,
  NO_SEVERITY,
]);

// How an entry's repeated cases are LISTED, when listing every one of them says the same
// thing several times. Omitted is the default every entry has today: one line per case.
//
// "subject" is for a check whose cases repeat one SUBJECT in several places - the same
// remote host reached from three files. The first place keeps its line and counts the rest
// onto it. The rest are numbered and settled like any other case, they just do not print
// (src/report/order.js, the same mechanism as the display cap).
//
// Two cases fold together only when their lines would have said the SAME THING apart from
// where they are - the subject, its detail, and any note a reviewer wrote. A differing
// note is a person's own words about one case, and folding it away would lose them.
//
// A display decision, never a review one: nothing here changes what is found, what is
// asked, or what a verdict can settle.
export const COLLAPSE_MODES = new Set(["subject"]);

// The `input` a check entry declares - which add-on artifact is ctx.artifact when the
// check runs, and, where the answer can only exist in one review mode, WHICH MODE it runs
// in. "source" = the REVIEW TARGET, the readable submitted code (the readable
// --sca-extracted in an SCA review, the built XPI in an XPI review - the only artifact
// there). "xpi" = ALWAYS the built XPI (the shipped artifact), analysed in both modes.
// "sca" = the submitted source archive, which the build and dependency checks read (and
// which `source` points at in a source review, being the target there). "all" = EVERY
// artifact this review has, named ctx.xpi and ctx.sca and with no ctx.artifact - two of
// them in an SCA review, and in an XPI review just the one, with ctx.sca null. "all" is
// the only route that can see more than one, so a cross-artifact comparison is a thing
// the registry declares rather than something setup does invisibly and hands down as a
// flag. What a route hands over is not a promise that it is there: a check on "all"
// tests for the artifact it needs before reading it, and decides for itself whether one
// is enough.
//
// Two kinds of check take "all". One COMPARES the artifacts, reading each by name and the
// Addon under it. The other asks every side the SAME question - is there a sink in this
// code - and runs the ordinary one-artifact body once per side, through perArtifact
// (src/checks/each-artifact.js), so each finding is minted by the artifact it is in. Both
// read the same two fields, and what differs is what they do with them.
//
// The archive exists only in an SCA review, so `input: sca` says "an SCA review" as well
// as "that artifact" - the mode is DERIVED from the route (SCA_ONLY_INPUTS, modeEligible)
// rather than declared a second time beside it. An entry that had to say both could get
// one of them wrong. An entry that says one cannot. "all" names no single artifact, so it
// pins no mode and runs in either.
//
// A check reads only the artifact its route names, and has no way to reach another (see
// buildXpiCtx / buildScaCtx / buildAllCtx). What the review computes about an artifact is
// read through that ctx's data getters (src/review/products.js), and a getter for data the
// routed artifact never has throws rather than answering nothing.
//
// A few checks read no artifact at all - only the shared records, ctx.manifest and
// ctx.experiments, which belong to no route because both are the built XPI's (see the
// RunContext in registry.js). Those declare "xpi": the route is inert for them, and the
// XPI is the artifact they are judging, reached through the record instead of through
// ctx.artifact. Routing is total, so there is still a value to declare, and this says which.
export const VALID_CHECK_INPUTS = new Set(["source", "xpi", "sca", "all"]);

/** What a BY-HAND entry declares instead. It runs no code and reads no artifact - it is
 *  settled by looking at the add-on listing page, or by installing the add-on and using
 *  it - so `none` is the whole vocabulary, and declaring it is what stops the absence of
 *  an `input` from being a default. A runnable check cannot say it: the set above does not
 *  hold it, and the schema gives each shape its own field. */
export const MANUAL_ENTRY_INPUTS = new Set(["none"]);

/** The routes whose artifact exists only in a source-code-archive review, so declaring one
 *  IS declaring the mode (modeEligible), and per-mode response wording is refused because
 *  the other mode's text could never print (assertResponse). buildScaCtx builds this
 *  sibling. An XPI review has none, and routeCtx would throw. Beside the set above because
 *  they are one axis: which artifact a check reads, and - where only one kind of review has
 *  it - which review. A route naming no single artifact is not here: "all" is whatever the
 *  review holds, so it pins no mode and may word itself per mode. */
export const SCA_ONLY_INPUTS = new Set(["sca"]);

// The per-review-mode response keys, keyed by the REVIEW_MODE fact that selects them
// (`mode?.sca`). An entry words its response ONCE for both modes (`response`) or ONCE PER
// mode (both keys, and no `response`) - never a mix. assertResponse enforces that, and
// responseOf is the only reader. These keys change what is PRINTED and nothing else: no
// check runs differently, no verdict or routing moves, so the mode reaches the text
// producers (findings, manual items, sweep entries) and stops there.
//
// The mode is the review's: a source code review when --sca-extracted is given, an XPI review
// otherwise (src/pipeline.js setupFacts.mode).
export const MODE_RESPONSES = Object.freeze({
  sca: "response-for-sca",
  xpi: "response-for-xpi",
});

/** What a check on a SINGLE-artifact route authors for its blind spot. It names no
 *  artifact because its route already does - the check reads one tree, and that is the
 *  tree its sweep is about. Beside the per-artifact spellings below because which of the
 *  two forms an entry may use is one decision (assertSweepInstruction), and a form spelled
 *  where it is read is one that can be spelled differently somewhere else. */
export const SWEEP_INSTRUCTION = "sweep-instruction";

/** The per-artifact sweep instruction keys, keyed by the ARTIFACT each one sends its
 *  reader into. A sweep names a file, so it is a request about exactly ONE tree, and
 *  `all` - the route that reads every artifact and so names none - is the one that has to
 *  say which: a check there words its instruction per artifact and gets an independent
 *  sweep out of each declaration it makes, one or two. The two forms are never mixed.
 *
 *  Keyed by the artifact rather than by a name of its own, because the key IS the answer:
 *  what preSweepOf records on the item, which folder the request names, and what every
 *  case the sweep returns is stamped with.
 *
 *  Shaped like MODE_RESPONSES above and read the same way, but the axis differs: that one
 *  picks WORDING from the review mode and changes nothing else, while this one produces a
 *  separate request per artifact. */
export const SWEEP_INSTRUCTIONS = Object.freeze({
  [ARTIFACT_XPI]: "sweep-instruction-for-xpi",
  [ARTIFACT_SCA]: "sweep-instruction-for-sca",
});

/** What a sweep of one ARTIFACT is called, in the places a name for it is needed: the
 *  `when:` fact that decides whether its step prints, the `{{placeholder}}` that step
 *  hands its request over with, and the one naming the file its answers are written to.
 *  Derived from the artifact rather than written out, and written out nowhere else - the
 *  pipeline mints the condition and src/report/sweep-files.js mints the slots, all from
 *  here, so the step, the condition and the slots cannot end up disagreeing about which
 *  tree they are for. */
export const sweepRun = (artifact) => `sweep-${artifact.toLowerCase()}`;
export const sweepSlot = (artifact) =>
  `sweep${artifact.charAt(0)}${artifact.slice(1).toLowerCase()}`;
export const sweepAnswersSlot = (artifact) => `${sweepSlot(artifact)}Answers`;

/** The build results that report the agent's attempt: it built the add-on in the
 *  build check (`agent-built`), its build failed (`agent-build-failed`), its rescue failed so
 *  nothing was built (`rescue-failed`), its rescued build did not reproduce the XPI so the
 *  source is reviewed as submitted (`rescue-mismatch`), the reviewer skipped the build of a
 *  vulnerable lock (`vulnerable-build-skipped`), or the build was judged unsafe so nothing was
 *  built (`build-unsafe`). The details blocks word exactly these in their
 *  LLM_BUILD_RESULT row (`build-results`, assets/registry.yaml). */
export const WORDED_BUILD_FACTS = [
  "agent-built",
  "agent-build-failed",
  "rescue-failed",
  "rescue-mismatch",
  "vulnerable-build-skipped",
  "build-unsafe",
];

/** What came of the build, as the review loop names it: one of WORDED_BUILD_FACTS, or the
 *  agent was not let build or nothing was checked, and the reviewer builds it
 *  (`self-build`). Exactly one holds in every review (src/report/loop.js
 *  buildResultFact). */
export const BUILD_RESULT_FACTS = [...WORDED_BUILD_FACTS, "self-build"];

/** The facts a CHECK's `when:` condition can name (src/checks/registry.js loadChecks), and a
 *  manual-checks entry's (manualChecks), all known before any check runs:
 *
 *  - `sca`: a source code review.
 *  - `eslint`: the run was given --eslint.
 *  - `build-judged`: the reviewer decided about the build in the build check
 *    (src/build-check/steps.js decision), which every agent source review does but one run
 *    with a build-guard check switched off.
 *  - `build-safe`: that decision held the build safe, the agent's verdict as the reviewer
 *    kept or overrode it.
 *  - `build-attempted`: the build check recorded a result of the agent's build (`built`,
 *    `failed`, `rescue-failed` or `rescue-mismatch`), exactly where the review loop's build
 *    result is not `self-build`.
 *  - `build-reproduced`: the agent built it, and the linter's comparison of what it built
 *    with the submitted XPI matched (src/build-check/steps.js xpiMatch).
 *  - `vulnerable-build-skipped`: the reviewer skipped the build of a lock the audit found
 *    vulnerable (`skip-vulnerable`), so nobody built it.
 *  - `listing`: the submission folder's listing (src/addon/listing.js) was read, so the
 *    listing checks the agent settles run, and their by-hand manual-checks twins do not.
 *  - `listing-theme`: the submission folder's listing (src/addon/listing.js) says the
 *    submission is a theme. Only a listing read and saying so sets it: one not given, or not
 *    telling the type, leaves it false.
 *  - `listing-payment-known`: the submission folder's listing stores its "requires payment"
 *    flag (`requiresPayment` true or false), so the agent can act on it. A listing not given,
 *    or a flag not recorded, leaves it false, and the reviewer looks at the live listing.
 *  - `listing-no-icon`: the submission folder's listing says the site showed no icon of its
 *    own (`files.icon` "none"), so there is no icon to judge. Only a listing read and saying
 *    so sets it: one not given, or one with an icon or not telling, leaves it false.
 *  - `native-messaging-declared`: the shipped manifest.json declares the nativeMessaging
 *    permission, in `permissions` or `optional_permissions`, so the native messaging question
 *    is raised: to the agent where a listing was read, and by its manual-checks twin
 *    otherwise.
 *  - `custom-experiment`: the add-on ships an Experiment that is not a published Thunderbird
 *    API draft (status `unsupported` in the Experiment verdict, one that shadows a built-in
 *    included), so a person reads its code. Drafts need no such reading: a pristine one is
 *    the published code, and experiment-modified reports a modified one.
 *
 *  Never a loop fact or a --llm-skip-* flag: those shape what the loop hands out, and a
 *  check's findings do not depend on them. */
export const CHECK_FACTS = [
  "sca",
  "eslint",
  "build-judged",
  "build-safe",
  "build-attempted",
  "build-reproduced",
  "vulnerable-build-skipped",
  "listing",
  "listing-theme",
  "listing-payment-known",
  "listing-no-icon",
  "native-messaging-declared",
  "custom-experiment",
];

/** The facts the review loop's `when:` conditions can name (src/checks/condition.js), and
 *  so what a step of it is printed under (stepsOf, src/report/phases.js):
 *
 *  - the flags the run was given (PROMPT_SKIPS, which the CLI offers).
 *  - `aborted`: a finding has aborted the review. Derived every pass (src/report/loop.js
 *    runOf), because a verdict can abort a review or take the abort back.
 *  - `sca`: a source code review.
 *  - `build-guarded`: every check an agent's build relies on (`build-guard`) runs, so the
 *    review may build the add-on itself.
 *  - `build-checked`: a build check came before this review, so its reader was given the
 *    build check's intro.
 *  - one `sweep-<artifact>` per tree with a sweep to run. Each sweepable artifact is its
 *    own fact, because each starts its OWN sweep agent against its own tree and a review may
 *    have one such tree or two. Taken from the artifacts that can be swept rather than
 *    listed, so a third one is declared once (SWEEP_INSTRUCTIONS) and not again here.
 *  - `first`: this is the review's first prompt - no phase has gone out yet.
 *  - `spawned`: `spawn` went out, so agents may still be running.
 *  - `decided`: the agent has judged something - `verify` or `settle` went out.
 *  - `closing`: the prompt being printed is the closing one (its phase answers `end`).
 *  - `unbuildable`: no build can be made from this source by the review's own rules - a
 *    finding of a check marked `review-unbuildable` stands, or the rescue failed or did not
 *    reproduce the XPI - so the build phases ask nothing.
 *  - the build result, exactly one of BUILD_RESULT_FACTS.
 *
 *  `first`, `spawned`, `decided`, `unbuildable`, `build-checked` and the build result are
 *  read off the review and the record each pass (runOf), and `closing` comes from the phase
 *  being printed (stepsOf). Every other name but `aborted`, `closing` and the flags is the key
 *  the run record answers under. */
export const REVIEW_PROMPT_FACTS = [
  ...PROMPT_SKIPS,
  "aborted",
  "sca",
  "build-guarded",
  "build-checked",
  ...Object.keys(SWEEP_INSTRUCTIONS).map(sweepRun),
  "first",
  "spawned",
  "decided",
  "review-url",
  "closing",
  "unbuildable",
  ...BUILD_RESULT_FACTS,
];

/**
 * The loop texts the LINTER owns, and the placeholder each one exists to carry. The
 * preamble is not one of them: it is a list of parts, checked like steps.
 */
export const PHASE_TEXTS = {
  frame: "{{review}}",
  handover: "{{command}}",
  refused: "{{problem}}",
  "saved-first": "{{file}}",
  "saved-last": "{{file}}",
  "review-link": "{{url}}",
};

/** What the closing phase (`answer: end`) hands the reviewer, whether the review settled or
 *  was aborted. */
export const FINAL_SLOTS = ["{{details}}", "{{tally}}"];

/**
 * Every verdict the loop knows. A PHASE accepts a subset of these, declared beside its
 * steps - `verify` takes `reported`/`withdrawn`, `settle` takes `reported`/`cleared`/`ask` -
 * because what an answer may be is a property of the phase, never of the file's shape.
 */
export const LOOP_VERBS = VERB_NAMES;

/** What one entry of a phase is answered WITH, which decides the shape the entry is handed
 *  over in and what the linter accepts back: `hints` is what a sweep found, a list per
 *  check, `verdict` is one of the phase's own verbs, `words` is a person's answer, theirs
 *  to write and not ours to judge, and `value` is a process value, one of the phase's own
 *  `values`, which steers the review and settles no item. Named as data because the loop
 *  reads it rather than the phase's name - a phase carries its vocabulary AND the kind of
 *  answer that vocabulary belongs to, and neither is inferred from what it is called. The
 *  build check reads its build's answer as `output` (src/report/handback.js outputAt), a
 *  kind no loop phase answers with. */
export const ANSWER_KINDS = ["hints", "verdict", "words", "value", "end"];

/** The answer kinds of a phase that asks about no review item: its work is what its steps do,
 *  so it is issued once. `hints` is handed back with an empty file, and reads the sweeps back
 *  on that hand-back. `value` is handed back with its one process value. `end` is the closing
 *  phase: issued once nothing else has work, and never handed back, because the review ends
 *  with it. */
export const ITEMLESS_ANSWERS = ["hints", "value", "end"];

/** The name the restart prompt answers under (`restart` in llm-phases), which offers an
 *  aborted source review a restart as an XPI review in place of the close
 *  (src/report/loop.js closeReview), and the value of it that restarts it (src/cli.js
 *  downgradeCase). A condition reads its answer as value(downgrade, id). */
export const DOWNGRADE_PHASE = "downgrade";
export const DOWNGRADE_RESTART = "xpi";

/** The facts the build check prompts' `when:` conditions can name: whether
 *  `experiment-folder` asks its reader for the Experiment folder - the built add-on declares
 *  Experiments (src/build-check/steps.js asksExperiments) - whether the reviewer overrode an
 *  unsafe verdict at `override-unsafe`, so `decision` does not show the Build Review Details a
 *  second time, and whether the audit at `analyze` found a high or critical advisory in the
 *  lock (`build-vulnerable`), which decides the answers `decision` offers. */
export const SCA_PROMPT_FACTS = [
  "find-experiment",
  "build-overridden",
  "build-vulnerable",
];

/** The prompts of modes experiment-folder and build-check, one step list each, named for the
 *  step that prints it (src/build-check/state.js BUILD_CHECK_STEP): `experiment-folder` where
 *  the agent names the Experiment folder in the source the linter extracted, `analyze` where
 *  the build is worked out, `override-unsafe` after an unsafe judgement, `decision` after a
 *  safe one or an overridden unsafe one, then `build` for a lock audited clean or `rescue` for
 *  a vulnerable one. Once the build check is done, the hand-back starts the review instead. */
export const SCA_PROMPT_STEPS = [
  "experiment-folder",
  "analyze",
  "override-unsafe",
  "decision",
  "build",
  "rescue",
];

/** The placeholder every one of those prompts carries: the command its run prints, which is
 *  how the reader reaches the next run. A list without it would leave its reader with
 *  nowhere to go. */
export const SCA_PROMPT_COMMAND = "{{flags}}";

/** The values the build check's SCA_BUILD_OVERRIDE question accepts back, by id, asked after
 *  an unsafe verdict only: nobody builds (`skip`), or the reviewer overrides the verdict and
 *  goes on to the build decision as if the build were safe (`continue`, worded for a
 *  vulnerable lock as `continue-vulnerable`, by its `when:`). It takes no words of the
 *  reviewer's own: it is only whether the verdict is overridden. Each id is authored once
 *  (assertScaPrompt). */
export const BUILD_OVERRIDE_VALUES = [
  "skip",
  "continue",
  "continue-vulnerable",
];

/** The values the build check's SCA_BUILD_DECISION question accepts back, by id: the
 *  reviewer's one decision about a build held safe, by the verdict or by their override. The
 *  agent builds a clean lock (`allow`), or the reviewer builds it (`manual`). The agent tries
 *  to rescue a vulnerable one and build it (`rescue`), or nobody builds it (`skip-vulnerable`,
 *  recorded as `vulnerableBuildSkipped`). Each is offered only where the audit says so (its
 *  `when:`). Each id is authored once (assertScaPrompt). An answer in the reviewer's own words
 *  is none of them: it holds the build unsafe, for the reasons it gives. */
export const BUILD_DECISION_VALUES = [
  "allow",
  "rescue",
  "manual",
  "skip-vulnerable",
];

/** The verdicts the build check records of the build the agent reported, by id: read off the
 *  SCA_BUILD_SAFETY_ISSUES list the agent hands back, `unsafe` where it holds an entry
 *  (src/build-check/steps.js analyzedAnswers). The review starts with the recorded one
 *  (src/pipeline.js). */
export const BUILD_SAFETY_VALUES = ["safe", "unsafe"];

/** The linter's comparison of what the agent's build produced with the submitted XPI, by id
 *  (src/build-check/steps.js xpiMatch): the record holds one, and the Build Review Details
 *  show it as LLM_BUILD_XPI_MATCH. */
export const BUILD_MATCH_VALUES = ["match", "no match"];
