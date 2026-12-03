// registry.yaml is the check registry. Its check-bearing section IS the phase -
// `deterministic-phase` (PHASE_SECTIONS) - so a check's phase IS the section it lives in,
// and no entry declares one. Every entry there that carries a `check:` field links to a module in ./rules/ that
// implements that test. This loader reads the yaml, imports the linked module for each
// (selected) entry, runs it, and stamps each returned finding with the entry's id (the
// check filename stem) and its severity. runChecks names the phase it runs, so a section it
// never asks for is inert.
//
// A check is a pure detector: it decides verdicts and emits findings carrying
// only `file`/`loc`/`item`/`hint` - never prose. The registry entry is the
// check's declarative contract: `severity` (the source of a finding's impact,
// stamped unconditionally - UNLESS it is `auto`, which delegates the per-finding
// severity to the check), and the text shown for it (`response`, `instructions`).
// Neither half leaks into the other.
//
// A check returns one shape, { findings, escalations }, each a list or left out: its
// findings, and the cases it could not settle. The orchestrator (runChecks) repacks
// those as to-do items via escalation.js and is the sole authority on the to-do
// sections: which one a check's cases are listed under follows from the reader the
// check authored wording for, and is never a property of the case.
//
// The shared `ctx` passed to run() is the RunContext typedef below, which is the
// one description of it: what a check may read, and from where.
//
// Belongs here: the Registry class (the queried view of registry.yaml), loading
// and filtering rule modules, the RunContext type, and runChecks - the loop
// that runs checks, resolves escalations, and stamps id and severity. Does NOT
// belong here: building the ctx, which is src/checks/context.js. The per-case
// escalation policy - src/checks/escalation.js. Any check's detection logic - a
// module under src/checks/rules/* (shared analysis in src/lib/*).
// Resolving a ruleId to user text and laying out the report -
// src/report/responses.js and src/report/format.js.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { displayLine } from "../util/text.js";

import { SECTION, SEVERITY } from "../report/finding.js";
import { MAX_HINT, MAX_NOTE } from "../config.js";
import { callsOf, holds, namesOf, parseCondition } from "./condition.js";
import { artifactLabel } from "../report/artifact.js";
import { ARTIFACT_NONE, assertLocus } from "../lib/artifacts.js";
import { VERB, VERB_NAMES, verbNamed } from "../report/verbs.js";
import { progress, debug, FEED } from "../util/log.js";
import { red, green, blue } from "../util/color.js";
import { manualEscalations } from "./escalation.js";
import { VERDICT } from "../lib/enum.js";
import { SECTIONS, assertSection } from "./registry-schema.js";
import {
  SCA_ONLY_INPUTS,
  MODE_RESPONSES,
  SWEEP_INSTRUCTION,
  SWEEP_INSTRUCTIONS,
  AUTO_SEVERITY,
  NO_SEVERITY,
  HOLD_OR_ERROR,
  CONCRETE_SEVERITIES,
  PHASE_TEXTS,
  FINAL_SLOTS,
  LOOP_VERBS,
  SCA_PROMPT_FACTS,
  SCA_PROMPT_STEPS,
  SCA_PROMPT_COMMAND,
  BUILD_DECISION_VALUES,
  BUILD_OVERRIDE_VALUES,
  REVIEW_PROMPT_FACTS,
  CHECK_FACTS,
} from "./registry-vocabulary.js";
import { rethrowIfFatal, wiringError } from "../lib/errors.js";
import { verdictLabel } from "../report/verdict-label.js";
import { collapseUnusedFolders } from "../lib/unused-folders.js";

/** @typedef {import("../report/finding.js").Severity} Severity */

/**
 * The band a `warning` is published at under a run's policy: an error when the run was
 * given --warnings-as-errors, and the value itself otherwise.
 *
 * THE rule, in one place, asked at the two moments a band is handed out - when a finding is
 * stamped (runOneCheck) and when a reported case is suggested one (Registry suggestedVerdict
 * via bandOf). Everything downstream reads a band that is already settled, so the report's
 * headings, the tally, the JSON, resolveHolds, the early exit and the exit code all follow
 * without any of them knowing the flag exists.
 *
 * Only `warning` moves. A `hold` already blocks the review and is settled against the errors
 * this creates (src/report/finding.js resolveHolds), and `info` was never something the
 * developer was asked to resolve. A declaration token (auto/none/hold-or-error) passes
 * through untouched - it is not a band.
 * @param {?string} severity
 * @param {boolean} [warningsAsErrors]
 * @returns {?string}
 */
function bandUnder(severity, warningsAsErrors) {
  return warningsAsErrors && severity === SEVERITY.WARNING
    ? SEVERITY.ERROR
    : severity;
}

// The check-bearing yaml sections ARE the phases: a check's phase IS the section it
// lives in, so the two can never disagree and no entry declares a phase of its own.
// This is a CLOSED SET - the orchestrator (runChecks) looks up the phases it wants, in
// the order it runs them, so a section it never asks for is inert: adding an
// unrecognized section to registry.yaml changes nothing. The yaml's other top-level
// sections (permission-prompts, manual-checks, ...) are exactly that - never
// asked for here, and so not phases.
const PHASE_SECTIONS = Object.freeze({
  deterministic: "deterministic-phase",
});

/**
 * Whether `s` is a concrete finding severity (error/warning/info) - i.e. a value
 * a finding may actually carry into the report. "auto"/null/anything else is
 * not.
 * @param {unknown} s @returns {boolean}
 */
function isConcreteSeverity(s) {
  return CONCRETE_SEVERITIES.has(/** @type {string} */ (s));
}

const here = path.dirname(fileURLToPath(import.meta.url));
const RULES_DIR = path.join(here, "rules");
const DEFAULT_REGISTRY = path.resolve(here, "../../assets/registry.yaml");

/**
 * An entry a build check prompt names what the agent's build produced in: its question, and
 * the one answer it offers besides a path.
 * @typedef {{question: string, failed: {label: string, description: string}}}
 *   BuildOutputAsk
 */

/**
 * A question the build check puts to the reviewer: its text, and the answers it offers, each
 * by its id.
 * @typedef {{question: string,
 *   values: {value: string, label: string, description: string}[]}} BuildValueAsk
 */

/**
 * @typedef {object} LoadedCheck
 * @property {string} id
 * @property {string} title
 * @property {Severity|"auto"|"none"|"hold-or-error"} severity  The entry's declared
 *   severity, stamped onto the check's findings unless it delegates (see runOneCheck).
 * @property {boolean} [llmVerification]  Whether the agent verifies the check's findings
 *   (Registry verifiedByLlm), stamped onto each one that is not. Carried here for the same
 *   reason as `warningsAsErrors`.
 * @property {boolean} [warningsAsErrors]  The run's band policy (--warnings-as-errors),
 *   applied to each finding's FINAL severity in runOneCheck - which is the only value a
 *   check that delegates has. Carried here because runOneCheck takes no registry.
 * @property {?object} when  The condition the check runs under (`when:`), parsed, or null for
 *   a check that runs wherever its route does (conditionEligible).
 * @property {"source"|"xpi"|"sca"|"all"|undefined} input  Which artifact is ctx.artifact when
 *   the check runs (VALID_CHECK_INPUTS, registry-vocabulary.js). NOT what its findings are
 *   about - a locus answers that, from the holder that minted it. Required for every check.
 *   runChecks routes it (see buildXpiCtx / buildScaCtx).
 * @property {?string} section  Which to-do section its escalations are listed under
 *   (SECTION in src/report/finding.js), derived by sectionFor from the reader this check
 *   authored wording for. Null when it never escalates. The wording itself is NOT carried
 *   here - it is resolved per reader when an item is built (src/report/responses.js).
 * @property {object[]} [permissionTokens]  The permission-prompts token entries
 *   ({permissions, tokens, version bounds}), carried by every check and read by
 *   the one that scans for them.
 * @property {Function} run
 */

/**
 * The shared context passed to every check's run(ctx, check). Built once per
 * review (in runPipeline, once the eager setup has run) and read by the rule modules.
 * @typedef {object} RunContext
 * @property {import("../addon/load.js").Addon} artifact  The artifact this check was ROUTED
 *   to (its declared `input`), linked by reference: ctx.artifact IS the object the loader
 *   produced, so a reader can see which artifact a set of files belongs to. A check reads what
 *   that artifact was LOADED with off it - its views, the recorded path lists - and what the
 *   review COMPUTES about it (vendor reading, classification, parsed sources, build review)
 *   comes through the data getters below, never off the artifact. Nothing shipped-authoritative
 *   is on it: the manifest.json record and the experiment classification are asked of the built
 *   XPI once and shared, as ctx.manifest / ctx.experiments below, so a check cannot pair one
 *   artifact's manifest.json with another's files. Read its fields directly:
 *   `ctx.artifact?.x` guards against a routing bug, which must fail, not read as an empty
 *   review.
 *   ABSENT on the `all` route, which names no single artifact - see `xpi` / `sca` below.
 * @property {RunContext} [xpi]  On the `all` route only: the built XPI's own ctx - the same
 *   object siblings.xpi holds, so the analyses are memoized once and a locus is minted by
 *   the artifact it is actually in. The Addon under it is `ctx.xpi.artifact`.
 * @property {?RunContext} [sca]  On the `all` route only: the submitted archive's ctx, or
 *   null in an XPI review. Null rather than absent, so "this review has no archive" is a
 *   value a check can test. A check asking both sides the same question is written for ONE
 *   artifact and wrapped in perArtifact (src/checks/each-artifact.js). A check comparing
 *   them reads these two by name and says which side every read is about.
 * @property {object} cache  What this review DERIVES from that artifact, memoized per ctx and
 *   computed once on first ask: the locale scan, the eval scan, the outbound sinks, the
 *   permission analysis, the api resolution, the remote refs. Every slot is reached through
 *   its accessor in src/lib/*, never read directly, so a check asks a question rather than
 *   a field.
 * @property {import("../schema/index.js").SchemaIndex} schema  Resolved schema.
 * @property {?import("../addon/listing.js").Listing} listing  What the add-on's ATN listing
 *   says, from the submission folder of --llm-auto-review (src/addon/listing.js). Null in
 *   every other review. Review-level, the same on every route.
 * @property {?import("../lib/fork-candidates.js").ForkCandidate[]} forkCandidates  The
 *   add-ons on ATN whose name the submission uses, each by its name and slug
 *   (src/lib/fork-candidates.js), handed over when the normal checks start, null where the
 *   catalog could not be had. Review-level, the same on every route.
 * @property {() => Promise<object>} vendor  The artifact's vendor reading and every audit of
 *   it, computed on first ask (src/review/products.js) - the review target only.
 * @property {() => Promise<object>} bundled  The artifact's bundled classification, after
 *   the CDN identification.
 * @property {() => Promise<object[]>} jsSources  The artifact's parsed JS sources (see
 *   addon/sources.js).
 * @property {() => Promise<object[]>} apiUsages  Per-source extracted API usage.
 * @property {() => Promise<object>} buildReview  The build review - the source archive only.
 * @property {() => Promise<object[]>} lockInstalls  The lock entries that install another
 *   release than they name (src/vendor/locks.js findLockInjections) - the source archive
 *   only.
 * @property {() => Promise<Map<string, string>>} contentTypes  Each file's MIME type, as
 *   its magic bytes name it (src/lib/content-types.js) - every artifact.
 * @property {?import("../addon/load.js").WebExtManifestRecord} manifest  The authoritative,
 *   SHIPPED manifest.json (the built XPI's - what Thunderbird loads), read once like `schema`:
 *   `json` the parse, `text` the manifest.json text (locateTokens reads it), `error` why
 *   it cannot be read, `loc` the position index (the record's `locus` reads it). ALWAYS a
 *   record: `present` says whether the artifact ships the file at all, so absent and
 *   unparsable stay separable even where a reader answers `!json` to both.
 *   Every manifest / permission / API check reads this. No artifact carries a record of its
 *   own, because loading derives none - it is read off the shipped store when the review asks
 *   (readWebExtManifest), and a source archive is never asked, its root manifest.json being a
 *   pre-build template no check reviews.
 * @property {?object} experiments  The Experiment verdict's classification
 *   (experimentVerdict): each group's status, and whether the review rejects it. Computed
 *   from the SHIPPED XPI, shared like the manifest.json. Null for a non-Experiment add-on.
 * @property {import("../lib/enum.js").ReviewMode} [mode]  Review mode: "xpi" (a built add-on, default) or
 *   "sca" (a source code archive). Gates checks via modeEligible.
 *
 *   The SHIPPED artifact (the built XPI) is deliberately NOT a ctx field off the `all`
 *   route: a check has no way to reach the artifact it was not routed to. The orchestrator builds a
 *   separate shipped context (buildXpiCtx, src/checks/context.js) and routes each
 *   `input: xpi` check to it - see runChecks / runOneCheck.
 * @property {Function} [note]  Narrate an investigation note to the feed:
 *   (locus, item, verdict) -> void, where the locus is the one a holder minted
 *   (ctx.artifact.at(file, loc)) and is refused if it cannot say which artifact it is
 *   in. Set by runChecks, absent in tests.
 */

/**
 * Check filename stem - the finding ruleId, also used by --checks-only/--checks-skip.
 * @param {string} checkFile
 * @returns {string}
 */
function stem(checkFile) {
  return String(checkFile).replace(/\.js$/, "");
}

/**
 * The response text an entry words for THIS review mode - the ONE place a per-mode
 * response is resolved, so no reader can pick a branch differently. An entry that words
 * its response once (`response`) answers the same for either mode, and one that words it per
 * mode (MODE_RESPONSES, both keys, no `response`) answers the mode's own text.
 *
 * `mode` is required, and an omitted one THROWS against a per-mode entry rather than
 * falling to the XPI branch: a missing argument would print an XPI text into a source
 * code review, and silently - renderFindings keeps the previous message when a template
 * comes back null (src/report/responses.js), so nothing downstream would say so. A
 * SUPPLIED `{ sca: undefined }` is a mode, and means XPI.
 *
 * Reads `mode?.sca`, which is the one fact that is true of both the REVIEW_MODE enum
 * member and the plain `{ sca }` the loop rebuilds from its state file - the same pair
 * artifactLabel already reads (src/report/artifact.js).
 * @param {?Record<string, any>} entry  A check or manual-checks entry.
 * @param {{sca?: boolean}} [mode]  The review mode.
 * @returns {?string}
 */
function responseOf(entry, mode) {
  if (!entry) {
    return null;
  }
  const perMode = entry[MODE_RESPONSES.sca] ?? entry[MODE_RESPONSES.xpi];
  if (perMode !== undefined && mode === undefined) {
    throw new Error(
      `check "${entry.check ?? entry.title}" words its response per review mode, but it ` +
        "was read with no mode - pass the review mode (responseFor/manualChecks/" +
        "sweepInstructions all take one)"
    );
  }
  const worded = entry[mode?.sca ? MODE_RESPONSES.sca : MODE_RESPONSES.xpi];
  return worded ?? entry.response ?? null;
}

/**
 * The parsed registry.yaml, read once and queried many times. It is the single
 * source for the checks to run, the manual-review to-do items, the
 * severity-group headings, and the reviewer-response templates - so the file is
 * parsed once per run rather than re-read per concern.
 */
export class Registry {
  /**
   * @param {Record<string, any>} doc  Parsed registry document.
   * @param {{warningsAsErrors?: boolean}} [policy]  What THIS RUN was told about the bands
   *   the registry hands out, as opposed to what the yaml says: --warnings-as-errors reads
   *   every warning as an error. Held beside the document rather than folded into it, so
   *   the authored severity stays readable (assertRegistry decides what an entry may
   *   declare, and a policy cannot make a warning entry eligible to abort a review).
   */
  constructor(doc, policy = {}) {
    this.doc = doc && typeof doc === "object" ? doc : {};
    this.warningsAsErrors = Boolean(policy?.warningsAsErrors);
  }

  /**
   * The same authored registry, read under a different run's policy.
   *
   * Shares `doc`: the yaml is what someone wrote, the policy is what this run was told, so
   * deriving one costs no re-parse and no second assert. For the pass that learns its
   * policy after the registry was built - a --llm-handback pass, which reads it off the
   * review's own state rather than off a command line it was never given (src/cli.js).
   * @param {{warningsAsErrors?: boolean}} policy
   * @returns {Registry}
   */
  withPolicy(policy) {
    return new Registry(this.doc, policy);
  }

  /**
   * The band this run publishes `severity` at, under its own policy (bandUnder).
   * @param {?string} severity
   * @returns {?string}
   */
  bandOf(severity) {
    return bandUnder(severity, this.warningsAsErrors);
  }

  /**
   * Every check entry that links to a rule module, each tagged with the `phase` it
   * runs in - which IS the section it came from (PHASE_SECTIONS). An escalating entry
   * additionally carries `instructions` (the manual-review message shown for a case it
   * could not settle).
   * @returns {object[]}  Each: { check, title, severity, phase, instructions?,
   *   response? }.
   */
  checkEntries() {
    /**
     * @param {object[]} [list]  Raw entries from one registry section.
     * @param {string} phase  The phase that section IS.
     * @returns {object[]}
     */
    const tag = (list, phase) =>
      (list || [])
        .filter((e) => e && typeof e.check === "string" && e.check)
        .map((e) => ({ ...e, phase }));
    return Object.entries(PHASE_SECTIONS).flatMap(([phase, section]) =>
      tag(this.doc[section], phase)
    );
  }

  /**
   * The registry entry for a ruleId - a rule-backed check, or one of the by-hand
   * `manual-checks`. Undefined if neither has it.
   *
   * Both kinds are included because this is the report's lookup: a to-do item asks for
   * its title, its instructions, its suggested response and the band a reported case
   * lands in, and a by-hand entry answers all four exactly as an escalating check does.
   * What separates them is whether a rule module RUNS, which is checkEntries() and
   * checkIds() - not this.
   * @param {string} ruleId
   * @returns {object|undefined}
   */
  checkEntry(ruleId) {
    return (this._byId ??= new Map(
      this.allEntries().map((e) => [stem(e.check), e])
    )).get(ruleId);
  }

  /**
   * The first half of a review item's fixed reference (src/report/order.js assignRefs): the
   * entry's position among allEntries(), counted from 1, which is its order in the registry
   * file. 0 for a ruleId no entry declares.
   * @param {string} ruleId
   * @returns {number}
   */
  refBase(ruleId) {
    return (
      (this._refBase ??= new Map(
        this.allEntries().map((e, i) => [stem(e.check), i + 1])
      )).get(ruleId) ?? 0
    );
  }

  /**
   * EVERY entry a ruleId can resolve to: the linked checks of every phase and the by-hand
   * manual ones. checkEntry() indexes exactly this set, so anything asked of "an entry" is
   * asked here and no list of them can be missed by asking only one.
   *
   * A manual-checks entry is marked `manualCheck`, which is the one thing its shape does
   * not say: it is listed by being declared rather than by raising a case, so it belongs
   * to no escalation section at all.
   * @returns {object[]}
   */
  allEntries() {
    return [
      ...this.checkEntries(),
      ...(this.doc["manual-checks"] || []).map((e) => ({
        ...e,
        manualCheck: true,
      })),
    ].filter((e) => e && typeof e.check === "string" && e.check);
  }

  /**
   * Ids of every linked check, across every phase section (for the --checks-only /
   * --checks-skip help).
   * @returns {string[]}
   */
  checkIds() {
    return this.checkEntries().map((e) => stem(e.check));
  }

  /**
   * Ids of the checks an agent's build relies on (`build-guard`): with any of them switched
   * off, the review neither judges the build nor shows the Build Review Details.
   * @returns {string[]}
   */
  buildGuardIds() {
    return this.checkEntries()
      .filter((e) => e["build-guard"])
      .map((e) => stem(e.check));
  }

  /**
   * The permission-prompts token vocabulary, projected for the check that scans the
   * add-on for it. Deliberately narrow: the token entries only - wording stays the
   * report layer's business, so a check has no window into any entry's prose or
   * severity.
   * @returns {object[]}
   */
  permissionTokens() {
    return (this._permissionTokens ??= this.permissionPrompts().map(
      ({ permissions, tokens, minStrictVersion, maxStrictVersion }) => ({
        permissions,
        tokens,
        minStrictVersion,
        maxStrictVersion,
      })
    ));
  }

  /**
   * A check's declared `input` - which sibling it ran on.
   *
   * NOT what its findings are about: a finding carries the artifact it is in, from the
   * holder that minted its locus (src/addon/load.js `at`, and the shipped manifest.json
   * record). Those are two questions, and this answers only the first.
   * @param {string} ruleId
   * @returns {"xpi"|"sca"|"source"|"all"}
   */
  inputFor(ruleId) {
    return this.checkEntry(ruleId)?.input ?? "source";
  }

  /**
   * The by-hand to-do items: every `manual-checks` entry whose `when:` holds over the run's
   * facts, already in the rendered {title, instructions, response} shape (these carry no
   * `{{item}}`). An entry with no `when:` is in every review. One with a condition stands in
   * for a check that runs where the condition fails, as the listing checks' twins do
   * (`NOT listing`). What a check ESCALATES is surfaced by the orchestrator (escalation.js),
   * not here.
   * @param {{sca?: boolean}} [mode]  The review mode, for an entry that words its
   *   response per mode (responseOf).
   * @param {Set<string>} [facts]  The run's facts (checkFacts), none by default.
   * @returns {{title: string, instructions?: string, response: ?string, ruleId: string,
   *   verdict: ?string, file: null, loc: null, artifact: string}[]}  Each carries a
   *   locus like any other item, naming no file and no artifact of the submission.
   */
  manualChecks(mode, facts = checkFacts()) {
    return this.allEntries()
      .filter((e) => e.manualCheck && conditionEligible(e, facts))
      .map((e) => ({
        title: e.title,
        instructions: e.instructions,
        response: responseOf(e, mode),
        // The same fields a rendered escalation carries, so the three to-do sections are
        // one kind of item with three origins: settling any of them shows the band it
        // lands in, and a verdict can report or clear it.
        ruleId: e.check,
        verdict: this.suggestedVerdict(e.check),
        // A by-hand reminder comes from the registry, not from reading an artifact, so no
        // holder minted it and it names no file. Its subject is what the entry declares -
        // `input: none`, the only value the schema admits here, because these are settled
        // by looking at the add-on listing page or by installing the add-on and using it.
        // So the hand-back gives them no tree, which is the answer rather than a gap.
        file: null,
        loc: null,
        artifact: ARTIFACT_NONE,
      }));
  }

  /**
   * The `check:` ids of the manual-checks entries. These are id metadata only -
   * the canonical id for each manual check (matching its docs/checks/<id>.html
   * page) - NOT runnable checks: they have no rule module and are deliberately
   * excluded from checkIds()/checkEntries(), so --checks-only/--checks-skip do
   * not act on them. Used for cross-referencing (docs, consistency tests).
   * @returns {string[]}
   */
  manualCheckIds() {
    return this.allEntries()
      .filter((e) => e.manualCheck)
      .map((e) => e.check);
  }

  /**
   * The heading shown above each severity group in the Found Issues section, as a
   * severity -> string map. Every severity has one and no other key is authored:
   * the registry schema declares it as a closed `prose-map`.
   * @returns {Record<string, string>}
   */
  issueHeadings() {
    const h = this.doc["issue-headings"];
    return h && typeof h === "object" ? h : {};
  }

  /**
   * The customer-facing verdict preamble for the Found Issues section, as a VERDICT_KEYS
   * -> string map: `none` when there are no findings, `rejected` when any is an error,
   * `hold` when one is a hold and none is an error, `feedback` otherwise. All four are
   * authored and no other key is: the schema declares a closed `prose-map`.
   * @returns {Record<string, string>}
   */
  verdictIntros() {
    const v = this.doc["verdict-intros"];
    return v && typeof v === "object" ? v : {};
  }

  /**
   * How this check's repeated cases are listed - its entry's `collapse`, or null for the
   * default of one line per case. Read once per item when the review is rendered
   * (src/report/responses.js) and carried on the item, so the sequence that numbers the
   * review (src/report/order.js) needs no registry of its own and every caller of it
   * cannot help but order the same way.
   * @param {string} ruleId
   * @returns {?string}
   */
  collapseOf(ruleId) {
    return this.checkEntry(ruleId)?.collapse ?? null;
  }

  /**
   * Whether this check's finding is kept only beside another item of the review in the
   * same file (`needs-other-file-finding`), read when the review is settled
   * (src/report/finding.js dropUnpairedNotices).
   * @param {string} ruleId
   * @returns {boolean}
   */
  needsOtherFileFinding(ruleId) {
    return this.checkEntry(ruleId)?.["needs-other-file-finding"] === true;
  }

  /**
   * The severity a REPORTED case of this check carries: its entry's `severity`, or
   * null when that is `none` (nothing to suggest - settling the case produces no
   * finding) or a value no finding can carry. The report prints it beside the
   * escalation's suggested response, so whoever settles the case can see which band
   * it lands in before they send that text.
   * @param {string} ruleId
   * @returns {?string}
   */
  suggestedVerdict(ruleId) {
    const s = this.checkEntry(ruleId)?.severity;
    // A hold-or-error case is suggested as the hold it is on its own. It only becomes
    // an error alongside a real one, and that is not this case's own weight.
    if (s === HOLD_OR_ERROR) {
      return SEVERITY.HOLD;
    }
    // One of the two moments a band is handed out (bandOf). The same value words the
    // question, the "Suggested verdict" printed beside it, the entry the agent is handed
    // and the finding a reported case becomes - so the case cannot be asked about in one
    // band and settled in another.
    return isConcreteSeverity(s) ? this.bandOf(s) : null;
  }

  /**
   * The sweeps a check authors for its own blind spot: one entry per instruction it
   * declares, each naming the artifact its reader is being sent into. Empty for a check
   * with no blind spot, which is most of them.
   *
   * A check scans for what it can name, and code outside that boundary leaves no trace to
   * key on - an enumerated set of transmission APIs says nothing about the sender it does
   * not list. Where the boundary cannot be closed by naming more, the check authors an
   * instruction for a reader instead, and what the reader finds belongs to THIS check -
   * routed the way that check routes its own cases: to a finding in its band and its
   * words, or to the question its instructions ask.
   *
   * A sweep NAMES A FILE, so it is a request about exactly one tree. On the
   * single-artifact routes the check's own `input` is that tree, and SWEEP_INSTRUCTION
   * leaves the artifact to whoever knows it - `null` here, filled in by preSweepOf from
   * the ctx the check ran on. On `input: all`, which names no single artifact, the entry
   * says it per instruction (SWEEP_INSTRUCTIONS) and each declaration is its own
   * independent sweep. Which form an entry may use is settled at load
   * (assertSweepInstruction), so nothing downstream has to ask.
   * @param {string} ruleId
   * @returns {{artifact: ?string, instruction: string}[]}
   */
  sweepTargets(ruleId) {
    return sweepTargetsOf(this.checkEntry(ruleId));
  }

  /**
   * Every sweep this registry authors, in registry order - which is the order the report
   * and every phase list them in, so the two agree. A check that declares two
   * instructions contributes two, adjacent and in SWEEP_INSTRUCTIONS order.
   * @param {{sca?: boolean}} [mode]  The review mode, for a check that words its
   *   response per mode (responseOf).
   * @returns {{check: string, artifact: ?string, title: string, severity: string,
   *   instruction: string, response: ?string}[]}
   */
  sweepInstructions(mode) {
    return this.checkEntries()
      .map((e) => ({ entry: e, id: stem(e.check) }))
      .flatMap(({ entry, id }) =>
        this.sweepTargets(id).map((t) => ({
          check: id,
          // Null where the route answers for it. preSweepOf is where that is resolved,
          // because it is the last place a ctx exists to ask.
          artifact: t.artifact,
          title: entry.title,
          // Non-null for every entry that reaches here: the registry assert refuses a
          // sweep instruction on a check with no band to stamp a reported case with.
          severity: this.suggestedVerdict(id),
          instruction: t.instruction,
          // What the developer would be told if the sweep finds something - the same text
          // a reported case is worded with. For the REPORT only: the agent hands back a
          // locus and the routing is the linter's, so it has no use for the wording and is
          // told not to produce any.
          response: responseOf(entry, mode),
        }))
      );
  }

  /**
   * The REVIEW LOOP's prompts: the preamble, the four texts the linter owns, and the
   * phases it hands out one per pass.
   *
   * `frame`, `handover`, `waiting` and `refused` are the linter's - authored once and
   * printed the same way every time, so no phase can forget to say how to hand back, that
   * the file has changed since the last pass, or that the review waits for a reply. `waiting(name)` fills that line with what the reply leads
   * to after the block of `name`. The phases author only what differs: their `intro` (often
   * empty) and their `steps`. The `preamble` is a list of parts, each printed where its
   * condition holds - on the first prompt, unless that prompt is already the closing one.
   *
   * A step or part comes back with its `when` condition already parsed, or null when it
   * carries none - the same shape the SCA prompt's steps come back in, so all of them are
   * filtered by one evaluator (src/checks/condition.js holds) against the facts their run
   * meets.
   * `buildResults` is what the details blocks' LLM_BUILD_RESULT row says came of the agent's
   * build, per result shown (WORDED_BUILD_FACTS). A phase is `routed` where a check asks
   * its question there (`asked-in`), which ties issuing it to that check's open to-do
   * (src/report/phases.js nextPhase).
   * `permissionRule` is what an agent does where a tool refuses a step of the review, printed
   * under the heading of every prompt (permissionRule).
   * @returns {{preamble: {when: ?object, text: string}[], permissionRule: string,
   *   frame: string, handover: string,
   *   waiting: (name: string, count?: number) => string, refused: string,
   *   saved: (number: string, file: string) => {first: string, last: string},
   *   reviewLink: (url: string) => string,
   *   buildResults: Record<string, string>,
   *   phases: {name: string, answer: string,
   *   endsTurn: boolean, verbs: string[],
   *   verbProse: object, intro: string,
   *   steps: {when: ?object, text: string}[], routed: boolean, question: ?string,
   *   values: {value: string, label: string, description: string,
   *   reports: ?string}[]}[]}}
   */
  llmPhases() {
    const p = this.doc["llm-phases"];
    const routed = new Set(
      this.allEntries()
        .map((e) => e["asked-in"])
        .filter((name) => typeof name === "string")
    );
    return {
      preamble: p.preamble.map(loadedStep),
      permissionRule: this.permissionRule(),
      frame: p.frame,
      handover: p.handover,
      // The waiting line ending the block of `name`, naming what the reply leads to.
      waiting: (name, count) =>
        p.waiting.text
          .split("{{next}}")
          .join(p.waiting.next[name])
          .split("{{count}}")
          .join(String(count)),
      refused: p.refused,
      // The first and last line of every printed prompt, naming its saved file.
      saved: (number, file) => ({
        first: p["saved-first"]
          .split("{{number}}")
          .join(number)
          .split("{{file}}")
          .join(file),
        last: p["saved-last"].split("{{file}}").join(file),
      }),
      // The line the close ends on, linking the add-on's review page on ATN.
      reviewLink: (url) => p["review-link"].split("{{url}}").join(url),
      buildResults: { ...p["build-results"] },
      phases: p.phases.map((phase) => loadedPhase(phase, routed)),
      // The restart prompt, issued in place of the close where an aborted source review may
      // be restarted as a review of its XPI alone (src/report/loop.js closeReview). Shaped as a
      // process-value phase, and read under its name by value(downgrade, id).
      restart: loadedPhase(p.restart, routed),
    };
  }

  /**
   * The answers a manual review question offers, in the order the reviewer sees them.
   *
   * Each carries the `label` and `description` the reviewer reads and the `verdict` it settles
   * the item with - the last of which never leaves this process: the entry the agent relays
   * carries the first two, the answer comes back as the reviewer gave it, and mapping it to a
   * verdict happens here. Read once per review, and required: a question with no answers to
   * offer cannot be asked. A check may word its own (`manual-choices`), which its cases offer
   * in their place, so given a check id this answers that check's answers.
   * @param {string} [ruleId]  The check whose case is asked.
   * @returns {{label: string, verdict: string, description: string}[]}
   */
  manualReviewChoices(ruleId) {
    const own = ruleId
      ? this.checkEntry(ruleId)?.["manual-choices"]
      : undefined;
    return (own ?? this.doc["llm-manual-review-choices"]).map((c) => ({
      label: c.label,
      verdict: c.verdict,
      // `{{maxNote}}` is the one number in this text the linter owns: the limit it refuses
      // an answer past. Filled here so the reviewer is told what is enforced, rather than
      // what someone typed into the yaml alongside it.
      description: c.description.replace("{{maxNote}}", String(MAX_NOTE)),
    }));
  }

  /**
   * The note a REPORTED case of this check carries when the reviewer gave none, or null.
   *
   * Authoring one declares that the check's report IS what the reviewer found: its
   * response ends on a list, and the list is their words. The fallback keeps that list
   * from being empty - a marker the reviewer completes after pasting - and a check that
   * authors none never gets a note it was not given.
   * @param {string} ruleId
   * @returns {?string}
   */
  defaultNote(ruleId) {
    const note = this.checkEntry(ruleId)?.["default-note"];
    return typeof note === "string" && note !== "" ? note : null;
  }

  /**
   * The reason this check gives for aborting the review, or null when it does not abort
   * one. A check that names a reason BLOCKS: a finding it reports at error severity
   * settles the submission on its own, and the review is aborted rather than asking anyone to
   * carry on with it (src/report/early-exit.js).
   *
   * A reason id rather than a flag, because the report's closing text is a list: two
   * blocking causes produce two bullets, and neither wording is rewritten to make room
   * for the other. assertEarlyExit is what guarantees this resolves.
   * @param {string} ruleId
   * @returns {?string}
   */
  earlyExitFor(ruleId) {
    const reason = this.checkEntry(ruleId)?.["review-early-exit"];
    return typeof reason === "string" && reason !== "" ? reason : null;
  }

  /**
   * The reason this check gives for aborting the review LATE, or null when it names none. The
   * default way to abort. An error from such a check stops nothing while the review runs:
   * every check runs, and the loop still spawns, verifies and settles, so verify can withdraw
   * a wrong finding first. The review is aborted once nothing but the reviewer's questions and
   * the close is left (src/report/loop.js runOf), and a plain report is aborted at its end.
   * The reason is one of the same `review-early-exit` reasons (assertEarlyExit).
   * @param {string} ruleId
   * @returns {?string}
   */
  lateExitFor(ruleId) {
    const reason = this.checkEntry(ruleId)?.["review-late-exit"];
    return typeof reason === "string" && reason !== "" ? reason : null;
  }

  /**
   * Whether a review of the XPI alone cures this aborting check's finding
   * (`review-downgrade`): the archive or its build is what is wrong, not the shipped code. A
   * source review aborted only by such checks is offered a restart as an XPI review
   * (src/report/loop.js runOf). assertEarlyExit holds the marker to aborting checks of the
   * source archive.
   * @param {string} ruleId
   * @returns {boolean}
   */
  downgrades(ruleId) {
    return this.checkEntry(ruleId)?.["review-downgrade"] === true;
  }

  /**
   * Whether the agent audits this check's findings in `verify` (`llm-verification`). A check
   * that says no reports a person's decision or a fact from outside the add-on, which is
   * reported as it stands (src/report/phases.js phaseOf). True for an id with no entry, such
   * as a crashed check's.
   * @param {string} ruleId
   * @returns {boolean}
   */
  verifiedByLlm(ruleId) {
    return this.checkEntry(ruleId)?.["llm-verification"] !== false;
  }

  /**
   * What a finding of this check claims, the text `verify` judges it against
   * (`llm-verification-instruction`), or null for an id with no entry, such as a crashed
   * check's, and for a check the agent does not verify.
   * @param {string} ruleId
   * @returns {?string}
   */
  verificationInstructionFor(ruleId) {
    const text = this.checkEntry(ruleId)?.["llm-verification-instruction"];
    return typeof text === "string" && text !== "" ? text : null;
  }

  /**
   * Whether this aborting check's finding makes a build impossible by the review's own rules
   * (`review-unbuildable`): no usable package.json, or no single readable lock to install
   * from. A source review holding one asks nobody to build it, and goes on without the build
   * phases (src/report/loop.js runOf). assertEarlyExit holds the marker to aborting checks of
   * the source archive.
   * @param {string} ruleId
   * @returns {boolean}
   */
  unbuildable(ruleId) {
    return this.checkEntry(ruleId)?.["review-unbuildable"] === true;
  }

  /**
   * The early exit's authored prose: the line introducing the list, and the reason texts
   * by id. Returned whole rather than resolved per id, because the renderer needs the id
   * ORDER as authored - that is what makes two runs over one submission list the same
   * reasons in the same order.
   * @returns {{intro: string, reasons: Record<string, string>}}
   */
  earlyExitProse() {
    const block = this.doc["review-early-exit"];
    const ok = block && typeof block === "object";
    return {
      intro: ok && typeof block.intro === "string" ? block.intro.trim() : "",
      reasons:
        ok && block.reasons && typeof block.reasons === "object"
          ? block.reasons
          : {},
    };
  }

  /**
   * How an agent writes the prose of its own the reviewer and the developer read
   * (`llm-phases.prose-style`): said once in the first prompt of a run, and in each request a
   * report agent and sweep agent is handed.
   * @returns {string}
   */
  proseStyle() {
    return this.doc["llm-phases"]["prose-style"];
  }

  /**
   * How the agents that read the add-on's files read them (`llm-phases.reading-rule`): every
   * line of every file, said in the description request and in each sweep request.
   * @returns {string}
   */
  readingRule() {
    return this.doc["llm-phases"]["reading-rule"];
  }

  /**
   * What an agent does where a tool refuses to write a file the review names or to run its
   * command (`llm-phases.permission-rule`): it asks the reviewer for permission, rather than
   * ending the review. Printed under the heading of EVERY prompt, the review loop's and the
   * build check's alike, so no condition decides where it is needed and no prompt lacks it.
   * @returns {string}
   */
  permissionRule() {
    return this.doc["llm-phases"]["permission-rule"];
  }

  /**
   * The texts of the build check of a source code review: the intro the first prompt opens
   * with, and one list of steps per prompt (SCA_PROMPT_STEPS). Required, all of them: a run
   * whose whole output is one of these has nothing to print without it.
   *
   * A step comes back with its `when` condition parsed, never filtered here: which steps a run
   * prints is layout, decided in src/report/format.js beside the flags themselves. `when:
   * find-experiment` marks a step of `experiment-folder` about the Experiment folder, printed
   * only where the add-on declares Experiments, and `when: NOT build-overridden` a step of
   * `decision` printed only where `override-unsafe` did not come first.
   *
   * `buildOverride` is the question the override-unsafe prompt puts after an unsafe verdict:
   * its text and the two answers it offers, each by its id (BUILD_OVERRIDE_VALUES).
   * `buildDecision` is the reviewer's one decision about a build held safe, which the decision
   * prompt puts: its text and the answers it offers, each by its id (BUILD_DECISION_VALUES)
   * and with its `when:` parsed, or null for one offered for every build. Each step's
   * {{maxNote}} is filled with the length a reviewer's own words are held to, and {{maxHint}}
   * with the length of an issue's hint. The analyze prompt's {{issueShape}} is a block filled
   * where it is printed, with the shape of one issue in SCA_SOURCE, the one the hand-back
   * holds them to (src/report/format.js scaPromptLines, src/report/sweep.js). `buildOutput`
   * and `rescueOutput` are the entries the build and rescue prompts name what the build
   * produced in: the question, and the one answer each offers besides a path. How that output
   * compares with the submitted XPI is the linter's own comparison, asked of nobody.
   * @returns {{permissionRule: string, intro: string,
   *   steps: Record<string, {when: ?object, text: string}[]>,
   *   buildOverride: BuildValueAsk, buildDecision: BuildValueAsk,
   *   buildOutput: BuildOutputAsk, rescueOutput: BuildOutputAsk}}
   */
  llmScaReviewPrompt() {
    const p = this.doc["llm-sca-review-prompt"];
    const asked = ({ question, values }) => ({
      question,
      values: values.map(({ value, label, description, when }) => ({
        value,
        label,
        description,
        when: when === undefined ? null : parseCondition(when),
      })),
    });
    const output = ({ question, failed }) => ({
      question,
      failed: { label: failed.label, description: failed.description },
    });
    return {
      permissionRule: this.permissionRule(),
      intro: p.intro.replaceAll("{{proseStyle}}", this.proseStyle()),
      steps: Object.fromEntries(
        SCA_PROMPT_STEPS.map((name) => [
          name,
          p[name].map((step) => {
            const loaded = loadedStep(step);
            return {
              ...loaded,
              text: loaded.text
                .replaceAll("{{maxNote}}", String(MAX_NOTE))
                .replaceAll("{{maxHint}}", String(MAX_HINT)),
            };
          }),
        ])
      ),
      buildOverride: asked(p["build-override"]),
      buildDecision: asked(p["build-decision"]),
      buildOutput: output(p["build-output"]),
      rescueOutput: output(p["rescue-output"]),
    };
  }

  /**
   * The Found Issues response template for a finding's ruleId: the owning check's
   * response AS WORDED FOR `mode` (responseOf), or null where its entry authors none.
   * @param {string} ruleId
   * @param {{sca?: boolean}} [mode]  The review mode - required for a check that words
   *   its response per mode, which is what responseOf refuses to guess at.
   * @returns {?string}
   */
  responseFor(ruleId, mode) {
    return responseOf(this.checkEntry(ruleId), mode);
  }

  /**
   * The to-do wording a PERSON reads for a ref of this rule: the check's
   * `instructions-for-human`, or its `instructions` where one text serves either reader.
   * One text per check, because a check's cases all ask the same question.
   *
   * Raises rather than returning null. Every escalation has a human reader - a review with
   * no agent in it puts each one to a reviewer - so a check that raised a to-do and
   * authors no text a person can read is a bug in whatever raised it, and the alternative
   * is an item printed with nothing to answer.
   * @param {string} ruleId
   * @returns {string}
   */
  instructionsFor(ruleId) {
    const entry = this.checkEntry(ruleId);
    const text = entry?.["instructions-for-human"] ?? entry?.instructions;
    // Not a registry-shape rule, which is why it is asked here and not in assertRegistry:
    // a check that never escalates authors no wording and is right not to. What is wrong
    // is a to-do REF naming such a check.
    if (typeof text !== "string" || text === "") {
      throw new Error(
        `"${entry?.title ?? ruleId}" raised a to-do item but authors no ` +
          "`instructions-for-human` or `instructions` (assets/registry.yaml)"
      );
    }
    return text;
  }

  /**
   * Which to-do section a case this check escalates is listed under, derived from WHO its
   * question is for rather than declared: a check that authors wording an agent can be
   * handed is screened, so its cases are a code review step, and one that authors only a
   * question for a person is a manual one.
   *
   * Null when the check authors no wording at all - it never escalates - and null for a
   * manual-checks entry, which is a to-do rather than a check that raises one and so is
   * listed by being declared, not by a section.
   * @param {string} ruleId
   * @returns {?string}
   */
  sectionFor(ruleId) {
    const entry = this.checkEntry(ruleId);
    if (!entry || entry.manualCheck) {
      return null;
    }
    const authored = (key) =>
      typeof entry[key] === "string" && entry[key] !== "";
    if (authored("instructions") || authored("instructions-for-llm")) {
      return SECTION.CODE_REVIEW;
    }
    return authored("instructions-for-human") ? SECTION.MANUAL_REVIEW : null;
  }

  /**
   * Which answers the `settle` phase offers for a case this check raised, or null where
   * the check narrows nothing and the phase's own verbs stand.
   *
   * Declared rather than derived, because the same shape means different things: a check
   * may author two wordings because its readers are asked two questions, or because one
   * question simply reads better in two voices. Only the author knows which, so only the
   * author says what an agent may answer.
   * @param {string} ruleId
   * @returns {?string[]}
   */
  settleVerbsFor(ruleId) {
    const verbs = this.checkEntry(ruleId)?.["settle-verbs"];
    return Array.isArray(verbs) ? [...verbs] : null;
  }

  /**
   * The loop phase a check's question is put to a person in, where it is not `ask` - or
   * null. A check names one when its question must be answered ALONE and before anything
   * else is asked: a build that did not succeed, or did not reproduce the XPI, aborts the
   * review before anyone is asked to install that XPI, so the question cannot wait in the
   * batch beside those that would. assertAskedIn guarantees the phase exists, takes a
   * person's words or one of its values, and that the check asks a question at all.
   * @param {string} ruleId
   * @returns {?string}
   */
  askedIn(ruleId) {
    const phase = this.checkEntry(ruleId)?.["asked-in"];
    return typeof phase === "string" && phase !== "" ? phase : null;
  }

  /**
   * The loop phase a case of this check is sent on to where the agent answers it with
   * `ask` in `settle`, or null where it goes on to `ask`. A check names one when a person
   * can hand the agent what the case is judged against, as the privacy policy on the
   * listing: the agent judges it there, and only what that does not settle reaches `ask`.
   * assertSentOnTo guarantees the phase is a verdict phase between `settle` and `ask`.
   * @param {string} ruleId
   * @returns {?string}
   */
  sentOnTo(ruleId) {
    const phase = this.checkEntry(ruleId)?.["sent-on-to"];
    return typeof phase === "string" && phase !== "" ? phase : null;
  }

  /**
   * Whether the agent's `ask` on a case of this check in `settle` carries a hint
   * (`ask-hint`), which is added to the case's own hint. assertAskHint guarantees the check offers
   * `ask` there and its instructions name the slot.
   * @param {string} ruleId
   * @returns {boolean}
   */
  askHint(ruleId) {
    return this.checkEntry(ruleId)?.["ask-hint"] === true;
  }

  /**
   * The wording an agent is handed for a case of this check in the phase it was sent on
   * to (`sent-on-instruction`), or null where the check names no such phase.
   * @param {string} ruleId
   * @returns {?string}
   */
  sentOnInstruction(ruleId) {
    const text = this.checkEntry(ruleId)?.["sent-on-instruction"];
    return typeof text === "string" && text !== "" ? text : null;
  }

  /**
   * The wording an AGENT is handed for a ref of this rule: the check's
   * `instructions-for-llm`, or its `instructions` where one text serves either reader.
   *
   * Null where the other accessor raises, and the asymmetry is the point: a check may
   * author a question only a person can answer, and such a check is never screened - its
   * cases route to the phase that asks a reviewer, so nothing downstream asks it for a
   * text it does not have.
   * @param {string} ruleId
   * @returns {?string}
   */
  llmInstructionsFor(ruleId) {
    const entry = this.checkEntry(ruleId);
    const text = entry?.["instructions-for-llm"] ?? entry?.instructions;
    return typeof text === "string" && text !== "" ? text : null;
  }

  /**
   * The per-permission-group token entries (top-level `permission-prompts` list),
   * with the comma-separated `permissions` parsed to an array, the optional
   * inclusive Thunderbird version bounds surfaced, and the optional usage `tokens`
   * (the code-level spellings that justify the permission. An entry without tokens is
   * deterministically undecidable - unused-permission then always escalates its
   * permissions).
   * @returns {{permissions: string[], tokens: string[],
   *   minStrictVersion: ?string, maxStrictVersion: ?string}[]}
   */
  permissionPrompts() {
    return (this.doc["permission-prompts"] || [])
      .filter((e) => e && e.permissions != null)
      .map((e) => ({
        permissions: String(e.permissions ?? "")
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean),
        // Filter BEFORE stringifying: String(null) is the truthy "null", which
        // would match almost any code and silently disable the entry's
        // deterministic verdict.
        tokens: Array.isArray(e.tokens)
          ? e.tokens.filter((t) => t != null && t !== "").map((t) => String(t))
          : [],
        // Coerce to string so an unquoted numeric bound (min_strict_version: 154)
        // still parses - a bare YAML number would otherwise slip past parseVersion
        // and silently void the bound (see versionInBounds).
        minStrictVersion:
          e.min_strict_version != null ? String(e.min_strict_version) : null,
        maxStrictVersion:
          e.max_strict_version != null ? String(e.max_strict_version) : null,
      }));
  }
}

/**
 * Assert every section the review reads has entries: the phases in PHASE_SECTIONS, and
 * `manual-checks`.
 * The sections ARE the control flow: runChecks looks each phase up BY NAME and runs
 * whatever it finds, and the report lists whatever `manual-checks` holds. So a renamed or
 * misspelled section does not fail loudly - it yields an empty list, and nothing downstream
 * can tell that apart from "this phase has no checks" or "this review asks nothing". This
 * turns it into a loud abort. Asked of a whole registry only, never of a caller's partial
 * one. Exported so the guard can be tested directly against a synthetic doc.
 * @param {Record<string, unknown>} doc  The parsed registry document.
 * @param {string} registryPath  For the error message.
 */
export function assertRequiredSections(doc, registryPath) {
  for (const section of Object.keys(SECTIONS)) {
    if (doc[section] === undefined) {
      throw new Error(
        `Registry ${registryPath}: the section "${section}" is missing. Every section the ` +
          "review reads must be declared - an absent one would silently drop that whole " +
          "list from every review."
      );
    }
  }
}

/**
 * Assert one check entry's declarative contract - everything about it that is decided by
 * the yaml alone, whatever this run was asked to check.
 *
 * Asked of every entry the registry declares, whatever this run was told to check: a rule
 * that only holds for the entries a run happens to load is a rule the next run can break.
 * @param {object} entry  From registry.allEntries(), so a manual check is marked.
 * @param {string} at  The registry path, for the message.
 */
function assertEntry(entry, at) {
  const id = stem(entry.check);
  // A rule entry names its module. A manual check has none, so it is named by its id.
  const where = entry.manualCheck
    ? `Registry ${at}: the manual-checks entry "${id}"`
    : `rules/${id}.js`;
  // Declared, never defaulted: a check's impact is configuration, so an entry that
  // omits it is a registry mistake rather than a request for the strictest value.
  // An escalate-only check declares one too - it says what a finding from it would
  // mean, should the check ever gain one.
  const severity = entry.severity;
  // Whether the entry authors wording a PERSON could be asked - `instructions-for-human`,
  // or an `instructions` that serves either reader. Both branches below are about that
  // reader: a manual check is only ever put to one, and an escalation must be answerable
  // in a review with no agent in it.
  const authored = (key) => typeof entry[key] === "string" && entry[key] !== "";
  const forLlm = authored("instructions-for-llm");
  const forHuman = authored("instructions-for-human");
  const wording = forHuman || authored("instructions");
  // A manual check IS a to-do item rather than a check that raises one, so it declares no
  // `escalation` and no `input`: it reads no artifact, and lists its case wherever its
  // `when:` holds, in every review where it has none.
  if (entry.manualCheck) {
    if (!wording) {
      throw new Error(
        `${where} authors no \`instructions\` - the question a reviewer answers IS the entry`
      );
    }
    assertCheckCondition(entry, where);
  } else {
    // A check does not declare where its cases are listed. It declares WHO its question
    // is for, by which wording it authors, and the section follows from that (sectionFor).
    // So an `escalation` here is a declaration nothing reads, and is refused rather than
    // ignored: an entry that means something other than what it says is worse than one
    // that fails to load.
    // The three shapes, and the fourth that is refused. Both failures below would
    // otherwise surface only when a case first reached them, which may be never.
    if (authored("instructions") && (forLlm || forHuman)) {
      throw new Error(
        `${where} authors \`instructions\` beside ` +
          `\`instructions-for-${forLlm ? "llm" : "human"}\` - \`instructions\` IS the ` +
          "text for either reader, so a second one is not an override but two answers to " +
          "one question"
      );
    }
    if (forLlm && !forHuman) {
      throw new Error(
        `${where} authors \`instructions-for-llm\` with no text a person can be asked. ` +
          "A review with no agent in it puts every escalation to a reviewer, so this " +
          "check's cases would be unaskable there, and a case the agent declines to " +
          "settle would have nowhere to land. Author `instructions-for-human` beside it, " +
          "or `instructions` for one text serving either reader"
      );
    }
    assertSettleVerbs(entry, where, authored("instructions") || forLlm);
    assertSweepInstruction(entry, where, severity);
    assertCheckCondition(entry, where);
  }
  // Outside the manual/rule branch: a manual-checks entry carries a response too, and
  // both kinds are listed in either review mode.
  assertResponse(entry, where);
  assertDefaultNote(entry, where);
}

/**
 * Assert a check's `when:` condition: it parses and names only facts known before any check
 * runs (CHECK_FACTS), with no value(phase, id), which only a loop prompt can read. It holds
 * in at least one run, or the check would never run. A `build-guard` check carries none:
 * whether every guard check runs decides `build-guarded` (src/report/loop.js reviewBody),
 * from the run's selection alone.
 * @param {object} entry
 * @param {string} where
 */
function assertCheckCondition(entry, where) {
  if (entry.when === undefined) {
    return;
  }
  assertCondition(entry.when, where, CHECK_FACTS, new Map());
  if (![true, false].some((sca) => mayRunInMode(entry, sca))) {
    throw new Error(
      `${where} has a \`when\` that holds in no run - the check would never run`
    );
  }
  if (entry["build-guard"]) {
    throw new Error(
      `${where} is a \`build-guard\` check and carries a \`when\` - whether every guard ` +
        "check runs decides `build-guarded`, from the run's selection alone"
    );
  }
}

/**
 * A sweep instruction sends a reader after what this check cannot detect, and what they
 * find becomes a case OF this check. Everything that must hold for that to be possible is
 * config, so it fails here rather than when a result first arrives - which may be never.
 *
 * A SWEEP IS LOCKED ONTO ONE TREE. A swept row names a file, and the same relative path
 * exists in both artifacts, so every sweep has to say which one its reader is being sent
 * into - the merge runs from a serialized state with no artifact left to ask, and the
 * reader cannot be told to search "the submission" when two trees are open. Which is why
 * the form an entry may use follows its route: on the single-artifact routes the `input`
 * IS the answer, so the flat `sweep-instruction` says nothing it would only be repeating.
 * On `input: all`, which names none, the entry says it per artifact
 * (SWEEP_INSTRUCTIONS) and each declaration becomes its own independent sweep.
 *
 * Note what is NOT required: that the check escalate at all. Not because a swept case
 * always becomes a finding - a check that authors wording routes it to whoever that
 * wording is for instead (src/report/sweep.js) - but because a check that authors none
 * has a route all the same, and it is the ordinary one.
 * @param {object} entry
 * @param {string} where  How the entry is named in a message.
 * @param {string} severity  The entry's (already validated) severity.
 */
function assertSweepInstruction(entry, where, severity) {
  const perArtifact = Object.values(SWEEP_INSTRUCTIONS);
  const forAll = entry.input === "all";
  // The form that does not belong on this route, refused before anything is read off it:
  // an entry that named its artifact twice could name it two different ways, and one that
  // named it nowhere would have nothing to hand the reader.
  const wrong = forAll ? [SWEEP_INSTRUCTION] : perArtifact;
  for (const key of wrong) {
    if (entry[key] !== undefined) {
      throw new Error(
        `${where} authors a \`${key}\` beside \`input: ${entry.input}\` - a sweep names ` +
          "one tree, and " +
          (forAll
            ? "a route carrying every artifact cannot say which. Author " +
              `\`${perArtifact.join("` or `")}\`, one or both`
            : `this route already says which. Author \`${SWEEP_INSTRUCTION}\``) +
          ", or drop the sweep"
      );
    }
  }
  const authored = (forAll ? perArtifact : [SWEEP_INSTRUCTION]).filter(
    (key) => entry[key] !== undefined
  );
  if (authored.length === 0) {
    return;
  }
  for (const key of authored) {
    if (typeof entry[key] !== "string" || entry[key].trim() === "") {
      throw new Error(
        `${where} has an invalid \`${key}\` ` +
          `${JSON.stringify(entry[key])} (expected a non-empty string)`
      );
    }
  }
  // A swept case that is reported is stamped with the check's own band. `auto` leaves the
  // band to each finding and `none` says the check emits none, so neither has one to give
  // - the sweep would return cases nothing could file.
  if (!isConcreteSeverity(severity) && severity !== HOLD_OR_ERROR) {
    throw new Error(
      `${where} authors a \`${authored[0]}\` but its severity ` +
        `${JSON.stringify(severity)} gives a reported case no band to carry`
    );
  }
  // A swept case carries no `item` and no `data`, so a placeholder in the response
  // would reach the developer literally, or leave the message unfilled entirely.
  for (const key of ["response", ...Object.values(MODE_RESPONSES)]) {
    if (typeof entry[key] === "string" && entry[key].includes("{{")) {
      throw new Error(
        `${where} authors a \`${authored[0]}\` but its \`${key}\` carries a ` +
          "{{placeholder}} - a swept case brings no item to fill it with"
      );
    }
  }
}

/**
 * Assert a check's `settle-verbs`: which of the `settle` phase's answers its cases offer.
 *
 * Entry-local rules only. That the verbs are ones the phase actually accepts is asked
 * separately (assertPhaseVerbSubsets), because this walk runs before the phases are
 * validated and also runs alone over a caller's partial document, where there are none.
 *
 * AT LEAST TWO, because fewer is not a judgement. A check offering only `reported` can
 * confirm its own cases but never drop one, and one offering only `cleared` can only delete
 * them. Either way the agent is rubber-stamping, and a check that wants that should not
 * be screened at all.
 * @param {object} entry
 * @param {string} where  How the entry is named in a message.
 * @param {boolean} screened  Whether the check authors wording an agent can be handed.
 */
function assertSettleVerbs(entry, where, screened) {
  const verbs = entry["settle-verbs"];
  if (verbs === undefined) {
    if (screened) {
      throw new Error(
        `${where} authors wording for an agent but no \`settle-verbs\` - which answers ` +
          "its cases accept is the check's to say, and a default nobody can see in the " +
          "entry is one nobody can review"
      );
    }
    return;
  }
  if (!screened) {
    throw new Error(
      `${where} authors \`settle-verbs\` but no wording an agent can be handed, so no ` +
        "agent is ever asked about its cases and nothing would read them"
    );
  }
  if (
    !Array.isArray(verbs) ||
    verbs.length === 0 ||
    verbs.some((v) => typeof v !== "string" || v.trim() === "") ||
    new Set(verbs).size !== verbs.length
  ) {
    throw new Error(
      `${where} has an invalid \`settle-verbs\` ${JSON.stringify(verbs)} ` +
        "(expected a non-empty list of distinct non-empty strings)"
    );
  }
  if (verbs.length < 2) {
    throw new Error(
      `${where} offers ${JSON.stringify(verbs)} and nothing else - one answer is not a ` +
        "judgement, it is a rubber stamp, so a screened check offers at least two"
    );
  }
}

/**
 * Assert how an entry words its response: ONCE for both review modes (`response`), or
 * ONCE PER mode (`response-for-xpi` AND `response-for-sca`, and no `response`). The two
 * forms are exclusive, because a mix leaves no reader able to say from the entry which
 * text a review prints - and the key that loses is prose nobody sees and nobody keeps
 * current. A misspelled key such as `response-for-sac` never reaches here: the registry
 * schema refuses any key it does not declare (src/checks/registry-schema.js).
 * @param {object} entry
 * @param {string} where  How the entry is named in a message.
 */
function assertResponse(entry, where) {
  const named = Object.values(MODE_RESPONSES);
  const worded = named.filter((key) => typeof entry[key] === "string");
  if (worded.length === 0) {
    return;
  }
  // The mix is asked FIRST, because it is the one an incomplete pair looks like: with a
  // `response` standing beside one mode's text, the other mode is not unworded, it is
  // worded twice - and which text it prints is exactly what the entry stops saying.
  if (typeof entry.response === "string") {
    throw new Error(
      `${where} authors \`response\` beside ` +
        `${worded.map((key) => `\`${key}\``).join(" and ")} - a check words its ` +
        "response once for both review modes or once per mode, never both ways: a " +
        "review reads one of them, so the rest is prose no report can reach"
    );
  }
  if (worded.length === 1) {
    const missing =
      worded[0] === MODE_RESPONSES.sca
        ? MODE_RESPONSES.xpi
        : MODE_RESPONSES.sca;
    const blind = missing === MODE_RESPONSES.xpi ? "an XPI" : "a source code";
    throw new Error(
      `${where} authors \`${worded[0]}\` and not \`${missing}\`, so ${blind} review ` +
        "has no wording for this check - a case it reports would reach the developer " +
        "with none. Word the other mode too, or word one `response` for both"
    );
  }
  // A check that runs in ONE mode has no use for the other mode's wording, and authoring it
  // would leave text nothing can print. Both directions, because the reasons differ: one is
  // read off the route, the other off the check's condition.
  if (SCA_ONLY_INPUTS.has(entry.input)) {
    throw new Error(
      `${where} reads the source archive (\`input: ${entry.input}\`) but words its ` +
        "response per review mode - the archive exists only in a source code review, so " +
        `\`${MODE_RESPONSES.xpi}\` is text nothing can print. Word one \`response\` instead`
    );
  }
  for (const sca of [true, false]) {
    if (!mayRunInMode(entry, sca)) {
      throw new Error(
        `${where} runs only in ${sca ? "an XPI" : "a source code"} review (its \`when\`) but ` +
          "words its response per review mode, so " +
          `\`${sca ? MODE_RESPONSES.sca : MODE_RESPONSES.xpi}\` is text nothing can print. ` +
          "Word one `response` instead"
      );
    }
  }
}

/**
 * Authoring a `default-note` declares that this check's report IS what the reviewer found:
 * its response ends on a list, and the marker stands in that list when they reported the
 * case without writing one.
 *
 * So it must be prose: an empty one leaves the response ending on a list introduction with
 * nothing beneath it, which is the defect the fallback exists to prevent.
 *
 * WHO the case was put to is not asked here. The marker is only ever consulted for a case
 * that was reported (src/report/verdicts.js), and a check that authors one is saying what
 * its response needs when nobody wrote the list - which is true of a case an agent settled
 * as much as of one a reviewer did.
 * @param {object} entry
 * @param {string} where  How the entry is named in a message.
 */
function assertDefaultNote(entry, where) {
  const note = entry["default-note"];
  if (note === undefined) {
    return;
  }
  if (typeof note !== "string" || note.trim() === "") {
    throw new Error(
      `${where} has an invalid \`default-note\` ${JSON.stringify(note)} ` +
        "(expected a non-empty string)"
    );
  }
}

/**
 * Assert that every check narrowing the `settle` phase narrows it to answers that phase
 * actually accepts.
 *
 * Its own pass, after assertPhases, for two reasons: the entry walk runs first and would
 * be reading a phase list nothing had validated yet, and it also runs alone over a
 * caller's partial document, which declares no phases at all. Splitting it keeps the
 * entry-local rules working there while this one stays exact here.
 *
 * The vocabulary is read off the phase rather than spelled again, so a verb the phase
 * does not offer - `withdrawn`, which belongs to auditing a claim - is refused without a
 * second list to keep in step.
 * @param {Registry} registry
 * @param {string} at  The registry path, for the message.
 */
export function assertPhaseVerbSubsets(registry, at) {
  const narrowing = registry
    .allEntries()
    .filter((e) => e["settle-verbs"] !== undefined);
  if (narrowing.length === 0) {
    return;
  }
  const settle = (registry.doc["llm-phases"]?.phases ?? []).find(
    (p) => p.name === SETTLE_PHASE
  );
  if (!settle) {
    throw new Error(
      `Registry ${at}: "${stem(narrowing[0].check)}" authors \`settle-verbs\` but there ` +
        `is no \`${SETTLE_PHASE}\` phase to narrow`
    );
  }
  for (const entry of narrowing) {
    for (const verb of entry["settle-verbs"]) {
      if (!settle.verbs.includes(verb)) {
        throw new Error(
          `Registry ${at}: "${stem(entry.check)}" offers \`${verb}\`, which the ` +
            `\`${SETTLE_PHASE}\` phase does not accept ` +
            `(it accepts: ${settle.verbs.join(", ")})`
        );
      }
    }
  }
}

/**
 * Assert every entry the registry declares, in one walk over the one set a ruleId can
 * resolve to - so no list of entries can be missed by asking only one of them.
 *
 * The id rule lives here because it is the same walk: one rule module is one entry in one
 * phase, and a manual check may not take a rule's id either. A second declaration would run
 * the check twice, and worse, the id -> entry index (a Map, keyed by that stem, and the
 * only way a finding - which carries just a ruleId - reaches its severity and response
 * text) would resolve to the LAST declaration: a duplicate can silently restamp a real
 * check's `error` as `info`.
 * @param {Registry} registry
 * @param {string} at  The registry path, for the message.
 */
export function assertEntries(registry, at) {
  // The registry's SHAPE, declared once (src/checks/registry-schema.js): which sections
  // exist, which keys each accepts, what each key holds, what it requires, and what it
  // recognizes only to refuse. Asked FIRST - an undeclared key is dropped by everything
  // downstream, so nothing later could notice it, and no semantic rule below should read a
  // field of the wrong type.
  //
  // The section list is the vocabulary too: a name not declared there is not one the review
  // reads, so a misspelt section would drop its whole list from every review in silence.
  for (const name of Object.keys(registry.doc)) {
    if (!SECTIONS[name]) {
      throw new Error(
        `Registry ${at}: the section \`${name}\` is not one this review reads, so ` +
          "everything in it would be ignored. The registry's sections are: " +
          `${Object.keys(SECTIONS).sort().join(", ")}`
      );
    }
  }
  // Shape, of every section this registry HAS. Whether it has them all is asked once, of a
  // whole registry (assertRequiredSections) - a partial load is a fragment on purpose.
  for (const [name, kind] of Object.entries(SECTIONS)) {
    if (registry.doc[name] !== undefined) {
      assertSection(registry.doc[name], kind, `Registry ${at}: ${name}`, name);
    }
  }

  const seen = new Set();
  for (const entry of registry.allEntries()) {
    const id = stem(entry.check);
    if (seen.has(id)) {
      throw new Error(
        `Registry ${at}: the check "${id}" is declared more than once. One rule module is ` +
          "one entry in one phase - a second declaration runs it again, and the id -> " +
          "entry lookup that stamps every finding's severity and response would silently " +
          "resolve to the last one."
      );
    }
    seen.add(id);
    assertEntry(entry, at);
  }
}

/**
 * Assert one authored prompt step, or one part of the review loop's preamble: what all of
 * them need, because they render through the same layout (stepLines, src/report/format.js).
 *
 * A step must be a mapping carrying prose, and it must not number itself: the renderer
 * numbers what survived that run's own filtering, so a literal number would print twice
 * and the second one would be wrong as soon as anything above it was withheld.
 *
 * It may carry one condition, `when:`, and nothing else: a step prints when its condition
 * holds over the facts the prompt names (`facts`), and always when it carries none. Any
 * other key would be dropped at load and the step would print in every run, so a typo of
 * the marker reads as a step that was never conditioned - which is refused rather than
 * read. A condition that does not parse, or names a fact the prompt does not know, is
 * refused too: a name nothing answers is false in every run, which no reader could tell
 * from a step that is never meant to print.
 * @param {unknown} step
 * @param {number} i  Its position, for the message.
 * @param {string} where  Which prompt it is in, with the registry path, for the message.
 * @param {string} noun  What its list calls one item, for the message: "`analyze` step"
 *   in the SCA prompt, "step" in a phase, "part" in the preamble.
 * @param {string[]} facts  The facts this prompt's conditions may name.
 * @param {Map<string, string[]>} [values]  The process values this prompt's conditions may
 *   read with value(phase, id): each phase answering `value`, with the ids it accepts.
 */
function assertStep(step, i, where, noun, facts, values = new Map()) {
  const nth = `${where} ${noun} ${i + 1}`;
  if (!step || typeof step !== "object" || Array.isArray(step)) {
    throw new Error(`${nth} is not a mapping`);
  }
  if (typeof step.text !== "string" || step.text === "") {
    throw new Error(`${nth} authors no \`text\``);
  }
  if (/^\d+[.)]\s/.test(step.text)) {
    throw new Error(
      `${nth} numbers itself: the prompt numbers the steps it prints, so an authored ` +
        "number would render twice"
    );
  }
  const stray = Object.keys(step).find(
    (key) => key !== "text" && key !== "when"
  );
  if (stray) {
    throw new Error(
      `${nth} authors \`${stray}\`, which this prompt cannot act on (expected ` +
        "`when`) - the step would print in every run"
    );
  }
  if (step.when === undefined) {
    return;
  }
  assertCondition(step.when, nth, facts, values);
}

/**
 * Assert a `when:` condition, of a step or of a process value: it parses, names only facts
 * its prompt knows, and every value(phase, id) it reads names a phase returning that id.
 * @param {string} when  The condition as authored.
 * @param {string} nth  How its owner is named in a message.
 * @param {string[]} facts  The facts the prompt knows.
 * @param {Map<string, string[]>} values  The process values a condition may read, by phase.
 */
function assertCondition(when, nth, facts, values) {
  let tree;
  try {
    tree = parseCondition(when);
  } catch (err) {
    throw new Error(
      `${nth} has a \`when\` that does not parse: ${err.message}`
    );
  }
  const unknown = namesOf(tree).find((name) => !facts.includes(name));
  if (unknown !== undefined) {
    throw new Error(
      `${nth} is conditioned on \`${unknown}\`, which this prompt does not know ` +
        `(expected one of: ${facts.join(", ")})`
    );
  }
  for (const {
    call,
    args: [phase, id],
  } of callsOf(tree)) {
    const ids = values.get(phase);
    if (!ids) {
      throw new Error(
        `${nth} reads \`${call}(${phase}, ${id})\`, but no phase of this prompt returns a ` +
          `process value called \`${phase}\``
      );
    }
    if (!ids.includes(id)) {
      throw new Error(
        `${nth} reads \`${call}(${phase}, ${id})\`, which \`${phase}\` never returns ` +
          `(expected one of: ${ids.join(", ")})`
      );
    }
  }
}

/**
 * One phase of the review loop as its readers take it, or the restart prompt, which is shaped
 * as one: its steps and process values parsed once, and whether a check asks its question
 * there (`routed`).
 * @param {object} phase  As authored.
 * @param {Set<string>} routed  The phases a check routes a to-do to (`asked-in`).
 * @returns {object}
 */
function loadedPhase(phase, routed) {
  return {
    name: phase.name,
    answer: phase.answer,
    endsTurn: phase["ends-turn"] === true,
    verbs: [...phase.verbs],
    // What each of those verbs MEANS, for the phase to render onto its entries. A
    // copy per phase rather than a shared reference, so nothing downstream can edit
    // the loaded registry by editing what it was handed.
    verbProse: Object.fromEntries(
      Object.entries(phase["verb-prose"] ?? {}).map(([verb, prose]) => [
        verb,
        { ...prose },
      ])
    ),
    intro: phase.intro,
    steps: phase.steps.map(loadedStep),
    routed: routed.has(phase.name),
    // A process-value phase's own question, for one no check routes a to-do to.
    question: phase.question ?? null,
    // What a process-value phase accepts back.
    values: (phase.values ?? []).map((v) => ({
      value: v.value,
      label: v.label,
      description: v.description,
      reports: v.reports ?? null,
      // The condition the value is offered under, parsed once as a step's is
      // (loadedStep), or null for a value offered in every run.
      when: v.when === undefined ? null : parseCondition(v.when),
    })),
  };
}

/**
 * One prompt step as its reader takes it: the text, and the condition it is printed under -
 * parsed once, here, or null for a step printed in every run. assertStep has already
 * refused a condition that does not parse.
 * @param {{text: string, when?: string}} step
 * @returns {{when: ?import("./condition.js").ConditionTree, text: string}}
 */
function loadedStep(step) {
  return {
    when: step.when === undefined ? null : parseCondition(step.when),
    text: step.text,
  };
}

/**
 * A process-value phase's values, checked at load. A phase answering `value` must offer some,
 * and no other kind may author them, or a question nobody asks. Each id is a name a `when:`
 * can read, and two equal ids or labels would make an answer mean either. A value that
 * `reports` a check aborts the review through that check, so the check must exist and abort,
 * early or late. The finding is the reviewer's answer, so it stands as reported: verify is
 * never asked about it (src/report/loop.js recordValue). A value may be offered under a
 * `when:`, checked as a step's is, and at least one value carries none, so the phase always
 * has an answer to offer.
 * @param {Registry} registry
 * @param {object} phase  The phase as authored.
 * @param {string} at  How it is named in a message.
 * @param {Map<string, string[]>} conditionValues  The process values a condition may read.
 */
function assertProcessValues(registry, phase, at, conditionValues) {
  if (phase.answer !== "value") {
    for (const key of ["values", "question"]) {
      if (phase[key] !== undefined) {
        throw new Error(
          `${at} answers with \`${phase.answer}\` but authors \`${key}\` - only a ` +
            "`value` phase hands over a question"
        );
      }
    }
    return;
  }
  const values = phase.values ?? [];
  if (values.length === 0) {
    throw new Error(
      `${at} answers with \`value\` but offers no \`values\` to answer with`
    );
  }
  for (const key of ["value", "label"]) {
    const seen = new Set();
    for (const v of values) {
      if (seen.has(v[key])) {
        throw new Error(`${at} offers the ${key} \`${v[key]}\` twice`);
      }
      seen.add(v[key]);
    }
  }
  if (values.every((v) => v.when !== undefined)) {
    throw new Error(
      `${at} offers every value under a \`when\` - at least one must be offered in every ` +
        "run, or the phase could ask with nothing to answer"
    );
  }
  for (const v of values) {
    if (!/^[a-z][a-z0-9-]*$/.test(v.value)) {
      throw new Error(
        `${at} value \`${v.value}\` is not a lower-case name a condition can read`
      );
    }
    if (v.when !== undefined) {
      assertCondition(
        v.when,
        `${at} value \`${v.value}\``,
        REVIEW_PROMPT_FACTS,
        conditionValues
      );
    }
    if (v.reports === undefined) {
      continue;
    }
    // Looked up without checkEntry, whose index is built once: asked during the load, it
    // would freeze the entries before anything after the load reads them.
    const entry = registry
      .allEntries()
      .find((e) => stem(e.check) === v.reports);
    const aborts =
      entry?.["review-early-exit"] !== undefined ||
      entry?.["review-late-exit"] !== undefined;
    if (!aborts || entry.severity !== SEVERITY.ERROR) {
      throw new Error(
        `${at} value \`${v.value}\` reports \`${v.reports}\`, which is not an error ` +
          "check with an early-exit or late-exit reason - the value could not abort the review"
      );
    }
    // The finding names no file, so the check's input is what says which artifact it is
    // about (src/report/loop.js recordValue): one that reads no single artifact cannot.
    if (!["xpi", "sca", "source"].includes(entry.input ?? "source")) {
      throw new Error(
        `${at} value \`${v.value}\` reports \`${v.reports}\`, whose \`input: ` +
          `${entry.input}\` reads no single artifact the finding could be about`
      );
    }
  }
}

// The phase whose answers a check may narrow: the one that settles what a check could not.
// Read by assertPhaseVerbSubsets.
const SETTLE_PHASE = "settle";

// The phase that puts the review's questions to a person, which a phase a case is sent on
// to must come before. Read by assertSentOnTo.
const ASK_PHASE = "ask";

// The build check's block that ends with the waiting line, beside the turn-ending phases.
const WAITING_DECISION = "decision";

// The turn-ending phase whose waiting line says how many questions follow.
const WAITING_ASK = "ask";

// The blocks a turn-ending phase shows, each ending with the waiting line.
const TURN_BLOCKS = ["{{buildDetails}}", "{{details}}"];

/**
 * The REVIEW LOOP's texts, checked at load: the four the linter owns, the preamble, and
 * every phase's steps, verbs and process values.
 *
 * The placeholders are checked because each one is the only way a value reaches the agent:
 * a `handover` with no `{{command}}` leaves it holding a decision and no way to hand it
 * back, and a `frame` with no `{{review}}` names no file at all.
 *
 * `verbs` is checked BOTH WAYS against the phase's `verb-prose`. A verb the phase accepts
 * but does not word is offered with nothing to choose on, and a verb it words but does not
 * accept is one the agent will be refused for using. Either is a drafting error, and
 * neither is visible by reading one of the two alone.
 * @param {Registry} registry
 * @param {string} at
 */
export function assertPhases(registry, at) {
  const doc = registry.doc["llm-phases"];
  const where = `llm-phases (${at})`;
  // Each linter-owned text must CARRY the placeholder it exists for - the linter fills it
  // there, and nothing else names that value.
  for (const [key, slot] of Object.entries(PHASE_TEXTS)) {
    if (!doc[key].includes(slot)) {
      throw new Error(
        `${where} \`${key}\` carries no ${slot} - the linter fills it there, and nothing ` +
          "else names that value"
      );
    }
  }
  // The preamble's parts are conditioned and printed like steps, so they are checked like
  // them: prose, not self-numbered, and a condition naming only facts this prompt knows.
  // The process values a condition may read: each phase answering `value`, by its name.
  // The restart prompt is shaped as a process-value phase, and checked as one.
  const prompts = [...doc.phases, doc.restart];
  if (doc.restart.answer !== "value" || doc.restart.question === undefined) {
    throw new Error(
      `${where} \`restart\` answers with \`${doc.restart.answer}\` - it is a process value, ` +
        "worded by its own `question`"
    );
  }
  const values = new Map(
    prompts
      .filter((phase) => phase.answer === "value")
      .map((phase) => [phase.name, (phase.values ?? []).map((v) => v.value)])
  );
  doc.preamble.forEach((part, i) =>
    assertStep(
      part,
      i,
      `${where} \`preamble\``,
      "part",
      REVIEW_PROMPT_FACTS,
      values
    )
  );
  // The review ends with ONE closing phase, the last, and it hands over what the reviewer
  // is left with. Two would leave the second unreachable, one that is not last would end
  // the review with phases still to come, and one missing a slot would drop that part of
  // the hand-over from every review.
  const ends = doc.phases.filter((phase) => phase.answer === "end");
  if (ends.length !== 1 || doc.phases.at(-1) !== ends[0]) {
    throw new Error(
      `${where} needs exactly one phase answering \`end\`, and it must be the last - ` +
        "the review ends with it"
    );
  }
  const closing = ends[0].steps.map((step) => step.text).join("\n");
  for (const slot of FINAL_SLOTS) {
    if (!closing.includes(slot)) {
      throw new Error(
        `${where} phase \`${ends[0].name}\` carries no ${slot} - the closing hands it ` +
          "over, whether the review settled or was aborted"
      );
    }
  }
  const seen = new Set();
  for (const phase of prompts) {
    const name = phase.name;
    if (seen.has(name)) {
      throw new Error(`${where} authors \`${name}\` twice`);
    }
    seen.add(name);
    const at2 = `${where} phase \`${name}\``;
    // A verdict phase states its vocabulary. No other kind takes a verb, and a verb
    // authored beside one would never be offered to anyone.
    if ((phase.answer === "verdict") !== phase.verbs.length > 0) {
      throw new Error(
        `${at2} answers with \`${phase.answer}\` but accepts \`${phase.verbs.join(", ")}\` - ` +
          "only a `verdict` phase names verbs, and it must name at least one"
      );
    }
    for (const verb of phase.verbs) {
      if (!LOOP_VERBS.includes(verb)) {
        throw new Error(
          `${at2} accepts \`${verb}\`, which is not a verdict this review knows ` +
            `(expected one of: ${LOOP_VERBS.join(", ")})`
        );
      }
    }
    assertProcessValues(registry, phase, at2, values);
    phase.steps.forEach((step, i) => {
      assertStep(step, i, at2, "step", REVIEW_PROMPT_FACTS, values);
    });
    // A turn-ending phase shows the block the waiting line is appended to: without one,
    // that line would reach no reader.
    if (
      phase["ends-turn"] &&
      !phase.steps.some((step) =>
        TURN_BLOCKS.some((slot) => step.text.includes(slot))
      )
    ) {
      throw new Error(
        `${at2} ends the turn but shows no ${TURN_BLOCKS.join(" or ")} - the waiting ` +
          "line is appended to that block"
      );
    }
    // Both ways, over the phase's `verb-prose`. A step does not name verbs: what an
    // answer means is rendered onto the entry that offers it, so this is where the agent
    // is told, and an unworded verb is one it is offered with nothing to choose on.
    const prose = phase["verb-prose"] ?? {};
    for (const verb of phase.verbs) {
      if (prose[verb] === undefined) {
        throw new Error(
          `${at2} accepts \`${verb}\` but its \`verb-prose\` says nothing about it, so ` +
            "an entry would offer it with no wording for when it applies"
        );
      }
    }
    for (const verb of Object.keys(prose)) {
      if (!phase.verbs.includes(verb)) {
        throw new Error(
          `${at2} words \`${verb}\` in its \`verb-prose\` but does not accept it, so the ` +
            "agent would be refused for doing what it was told"
        );
      }
    }
  }
  // The waiting line names what the reply leads to, filled per block from `next`: a
  // block with no entry would name nothing, and an entry for no block reaches no reader.
  if (!doc.waiting.text.includes("{{next}}")) {
    throw new Error(
      `${where} \`waiting\` carries no {{next}} - the linter fills it there with what ` +
        "the reply leads to"
    );
  }
  const turnEnding = prompts
    .filter((phase) => phase["ends-turn"])
    .map((phase) => phase.name);
  for (const name of turnEnding) {
    if (doc.waiting.next[name] === undefined) {
      throw new Error(
        `${where} phase \`${name}\` ends the turn but \`waiting\` has no \`next\` ` +
          "entry for it, so its waiting line would name nothing"
      );
    }
  }
  // Only `ask` hands out a batch, so only its entry says how many questions follow, and it
  // has to: a line naming a count in another block would print one nobody computed.
  if (doc.waiting.text.includes("{{count}}")) {
    throw new Error(
      `${where} \`waiting\` carries {{count}} - only its \`next\` entry for \`ask\` says ` +
        "how many questions follow"
    );
  }
  for (const [name, text] of Object.entries(doc.waiting.next)) {
    if ((name === WAITING_ASK) !== String(text).includes("{{count}}")) {
      throw new Error(
        name === WAITING_ASK
          ? `${where} \`waiting\` entry \`next.${name}\` carries no {{count}} - its ` +
              "line says how many questions follow"
          : `${where} \`waiting\` entry \`next.${name}\` carries {{count}} - only ` +
              `\`${WAITING_ASK}\` hands out a batch to count`
      );
    }
  }
  for (const name of Object.keys(doc.waiting.next)) {
    if (name !== WAITING_DECISION && !turnEnding.includes(name)) {
      throw new Error(
        `${where} \`waiting\` has a \`next\` entry for \`${name}\`, which is neither ` +
          `\`${WAITING_DECISION}\` nor a turn-ending phase, so no block ends with it`
      );
    }
  }
}

/**
 * The build check's prompts, checked at load.
 *
 * Each one is the whole output of its run - no review runs beside it - so a step it cannot
 * print, or a list that never names the command its run prints, is a run that leaves its
 * reader with nothing to do next. They refuse rather than printing half an instruction.
 * @param {Registry} registry
 * @param {string} at
 */
export function assertScaPrompt(registry, at) {
  const prompt = registry.doc["llm-sca-review-prompt"];
  const where = `llm-sca-review-prompt (${at})`;
  for (const name of SCA_PROMPT_STEPS) {
    prompt[name].forEach((step, i) => {
      assertStep(step, i, where, `\`${name}\` step`, SCA_PROMPT_FACTS);
    });
    if (!prompt[name].some((step) => step.text.includes(SCA_PROMPT_COMMAND))) {
      throw new Error(
        `${where} \`${name}\` carries no ${SCA_PROMPT_COMMAND} - the linter prints the ` +
          "command that carries the build check on there, and nothing else names it"
      );
    }
  }
  // Every answer is read as one of its ids, so each is authored once: a missing one could not
  // be chosen. What one build is offered is checked per build, over every combination of the
  // facts these prompts know: at least one answer, so the question never asks with nothing to
  // answer, and each under a label of its own, since two equal labels would read as either.
  // Two answers that are never offered together may share a label (`continue` and
  // `continue-vulnerable`, both "Continue building").
  const builds = SCA_PROMPT_FACTS.reduce(
    (sets, fact) => sets.flatMap((s) => [s, new Set([...s, fact])]),
    [new Set()]
  );
  for (const [key, values, ids] of [
    ["build-override", prompt["build-override"].values, BUILD_OVERRIDE_VALUES],
    ["build-decision", prompt["build-decision"].values, BUILD_DECISION_VALUES],
  ]) {
    const stray = values.find((v) => !ids.includes(v.value));
    if (stray) {
      throw new Error(
        `${where} \`${key}\` offers \`${stray.value}\`, which is not one of its answers ` +
          `(expected: ${ids.join(", ")})`
      );
    }
    for (const id of ids) {
      if (values.filter((v) => v.value === id).length !== 1) {
        throw new Error(
          `${where} \`${key}\` offers \`${id}\` other than once - it is ` +
            "one of the answers the build check reads, and needs exactly one"
        );
      }
    }
    // An answer may be offered under a `when:` over the facts these prompts know, as a
    // step may.
    for (const v of values) {
      if (v.when !== undefined) {
        assertCondition(
          v.when,
          `${where} \`${key}\` value \`${v.value}\``,
          SCA_PROMPT_FACTS,
          new Map()
        );
      }
    }
    for (const facts of builds) {
      const offered = values.filter(
        (v) => v.when === undefined || holds(parseCondition(v.when), facts)
      );
      const named = facts.size ? [...facts].join(", ") : "none of its facts";
      if (offered.length === 0) {
        throw new Error(
          `${where} \`${key}\` offers nothing to a build where ${named} hold(s) - every ` +
            "build must be offered an answer, or the question asks with nothing to answer"
        );
      }
      if (new Set(offered.map((v) => v.label)).size !== offered.length) {
        throw new Error(
          `${where} \`${key}\` offers one label twice to a build where ${named} hold(s) - ` +
            "an answer would read as either"
        );
      }
    }
  }
}

/**
 * Assert the answers a manual review question offers: each authors the label and the
 * description a reviewer reads, and the verdict the linter settles it with - which never
 * leaves the linter, but without it an answer settles nothing.
 * @param {Registry} registry
 * @param {string} at  The registry path, for the message.
 */
export function assertChoices(registry, at) {
  assertChoiceVerdicts(
    registry.doc["llm-manual-review-choices"],
    `llm-manual-review-choices (${at})`
  );
  // A check's own answers stand in for these, so they settle the same two ways, once each:
  // an answer list that could not clear, or could not report, would take a verdict away from
  // the reviewer.
  const global = registry.doc["llm-manual-review-choices"].map(
    (c) => c.verdict
  );
  for (const entry of registry.allEntries()) {
    const own = entry["manual-choices"];
    if (own === undefined) {
      continue;
    }
    const where = `"${stem(entry.check)}" manual-choices (${at})`;
    assertChoiceVerdicts(own, where);
    const verdicts = own.map((c) => c.verdict);
    if (
      verdicts.length !== global.length ||
      global.some((v) => verdicts.filter((w) => w === v).length !== 1)
    ) {
      throw new Error(
        `${where} settles with ${verdicts.join(", ")} - a check's own answers settle the ` +
          `way every manual review question's do, ${global.join(" and ")}, once each`
      );
    }
    if (new Set(own.map((c) => c.label)).size !== own.length) {
      throw new Error(
        `${where} offers one label twice - an answer would read as either`
      );
    }
  }
}

/**
 * Assert each answer offered to a person settles with a verdict a reviewer's answer can carry.
 * @param {{verdict: string}[]} choices
 * @param {string} where  How the list is named in a message.
 */
function assertChoiceVerdicts(choices, where) {
  choices.forEach((c, i) => {
    // The verdict must NAME one, and one that settles. A word that spells no verb reaches
    // the apply step as nothing at all, where every branch declines it and the case is
    // dropped with no finding - a reviewer's "Report" silently clearing the thing they
    // reported. `ask` is refused for its own reason: it moves an item to the phase that
    // asks a person, and a person is already answering.
    const verb = verbNamed(c.verdict);
    if (!verb || verb === VERB.ask) {
      throw new Error(
        `${where} answer ${i + 1} settles with \`${c.verdict}\`, which is ` +
          "not a verdict a reviewer's answer can carry " +
          `(expected one of: ${VERB_NAMES.filter((v) => v !== String(VERB.ask)).join(", ")})`
      );
    }
  });
}

/**
 * Assert everything the registry says about ITSELF: its entries, the two prompts, the
 * answers a question offers, and the report's authored prose.
 *
 * Called from loadRegistry, so an invalid registry aborts the run that READ it rather than
 * the run that happens to print the part that is wrong. Every rule here is decided by the
 * yaml alone - nothing needs a rule module, a flag, or an add-on - which is why they can
 * all be asked in one place, and why anything that does need one (a module's `run` export,
 * the --eslint gate) stays in loadChecks.
 *
 * `partial` is for a caller naming its OWN file - the unit tests, which declare one section
 * to exercise it in isolation. A partial doc is the point there, so the document-level
 * rules (every phase present, both prompts, the answers, the report's prose) are not asked
 * of it. Its ENTRIES are asked, because an entry is an entry wherever it is declared.
 * @param {Registry} registry
 * @param {string} at  The registry path, for the messages.
 * @param {{partial?: boolean}} [opts]
 */
function assertRegistry(registry, at, { partial = false } = {}) {
  assertEntries(registry, at);
  if (partial) {
    return;
  }
  assertRequiredSections(registry.doc, at);
  assertPhases(registry, at);
  assertPhaseVerbSubsets(registry, at);
  assertScaPrompt(registry, at);
  assertChoices(registry, at);
  assertEarlyExit(registry, at);
  assertAskedIn(registry, at);
  assertSentOnTo(registry, at);
  assertAskHint(registry, at);
  assertNeedsOtherFileFinding(registry, at);
  assertLlmVerification(registry, at);
}

/**
 * Assert every `needs-other-file-finding`: the check reports at a fixed band (error,
 * warning or info). A band decided at run time (`auto`, `hold-or-error`) or none at all
 * would make what the settled review drops depend on more than the file.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertNeedsOtherFileFinding(registry, at) {
  for (const entry of registry.allEntries()) {
    if (entry["needs-other-file-finding"] !== true) {
      continue;
    }
    if (!CONCRETE_SEVERITIES.has(entry.severity)) {
      throw new Error(
        `Registry ${at}: "${stem(entry.check)}" sets \`needs-other-file-finding\` on ` +
          `severity ${JSON.stringify(entry.severity)}, which is not a fixed band (` +
          `${[...CONCRETE_SEVERITIES].join(", ")})`
      );
    }
  }
}

/**
 * Assert every `sent-on-to`: it names a phase that comes after `settle` and before `ask`,
 * and the check offers `ask` in `settle` (its `settle-verbs`, or the phase's own where it
 * narrows nothing). A phase before `settle` would be passed over once the case reached it,
 * and one after `ask` would leave a case the agent could not judge with nowhere to go.
 *
 * The phase is one of two kinds, and the wording a case is handed there follows from it:
 * - a phase the agent judges in (`answer: verdict`, accepting `ask` so what it cannot tell
 *   still reaches a person): the case is judged by its check's `sent-on-instruction`, since
 *   the wording it was screened by asks a different question.
 * - a phase a person answers (`answer: words`): the case is put to them in its check's
 *   wording for a person (`instructions-for-human`), so it authors no `sent-on-instruction`,
 *   which nobody would read.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertSentOnTo(registry, at) {
  const phases = registry.doc["llm-phases"]?.phases ?? [];
  const position = (name) => phases.findIndex((p) => p.name === name);
  for (const entry of registry.allEntries()) {
    const name = entry["sent-on-to"];
    const instruction = entry["sent-on-instruction"];
    const where = `Registry ${at}: "${stem(entry.check)}"`;
    if (name === undefined) {
      if (instruction !== undefined) {
        throw new Error(
          `${where} authors \`sent-on-instruction\` without \`sent-on-to\` - no phase ` +
            "would ever hand that wording out"
        );
      }
      continue;
    }
    const at2 = position(name);
    const phase = phases[at2];
    const judged =
      phase?.answer === "verdict" && phase.verbs.includes(String(VERB.ask));
    const answered = phase?.answer === "words";
    if (
      !(judged || answered) ||
      at2 <= position(SETTLE_PHASE) ||
      at2 >= position(ASK_PHASE)
    ) {
      throw new Error(
        `${where} is sent on to \`${name}\`, which is not a phase between ` +
          `\`${SETTLE_PHASE}\` and \`${ASK_PHASE}\` that the agent judges in, accepting ` +
          "`ask`, or that a person answers"
      );
    }
    if (judged && instruction === undefined) {
      throw new Error(
        `${where} is sent on to \`${name}\`, where the agent judges it, but authors no ` +
          "`sent-on-instruction` - a case sent on is judged by the instruction written for " +
          "that phase"
      );
    }
    if (answered && instruction !== undefined) {
      throw new Error(
        `${where} is sent on to \`${name}\`, which a person answers in the check's wording ` +
          "for a person - its `sent-on-instruction` would be read by nobody"
      );
    }
    const offered =
      entry["settle-verbs"] ?? phases[position(SETTLE_PHASE)].verbs;
    if (!offered.includes(String(VERB.ask))) {
      throw new Error(
        `${where} is sent on to \`${name}\` but offers no \`ask\` in ` +
          `\`${SETTLE_PHASE}\`, so no case of it is ever sent on`
      );
    }
  }
}

/**
 * Assert every `ask-hint`: the check offers `ask` in `settle` (its `settle-verbs`, or the
 * phase's own where it narrows nothing), since only an `ask` carries the hint, and its
 * `instructions-for-llm` name "askHint", since they are what says what the hint holds.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertAskHint(registry, at) {
  const phases = registry.doc["llm-phases"]?.phases ?? [];
  const settle = phases.find((p) => p.name === SETTLE_PHASE);
  for (const entry of registry.allEntries()) {
    if (entry["ask-hint"] !== true) {
      continue;
    }
    const where = `Registry ${at}: "${stem(entry.check)}" sets \`ask-hint\``;
    const offered = entry["settle-verbs"] ?? settle?.verbs ?? [];
    if (!offered.includes(String(VERB.ask))) {
      throw new Error(
        `${where} but offers no \`ask\` in \`${SETTLE_PHASE}\`, so no hint is ever written`
      );
    }
    const text = entry["instructions-for-llm"];
    if (typeof text !== "string" || !text.includes('"askHint"')) {
      throw new Error(
        `${where} but its \`instructions-for-llm\` do not say what "askHint" holds`
      );
    }
  }
}

/**
 * Assert what `llm-verification` asks of its check. A check the agent verifies says what its
 * findings claim (`llm-verification-instruction`), since verify judges each finding against
 * that text and nothing else says what the claim is. A check the agent does not verify
 * authors no such text, which nothing would read, and no sweep: a sweep's hints are merged
 * into its findings as claims, and verify is what audits them, so they would be reported
 * unchecked.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertLlmVerification(registry, at) {
  for (const entry of registry.allEntries()) {
    const instruction = entry["llm-verification-instruction"];
    const authored = typeof instruction === "string" && instruction !== "";
    if (entry["llm-verification"] === true && !authored) {
      throw new Error(
        `\`${entry.check}\` is verified by the agent but authors no ` +
          "`llm-verification-instruction` - verify judges each finding against that text, " +
          `which says what the check claims (${at})`
      );
    }
    if (entry["llm-verification"] === false && authored) {
      throw new Error(
        `\`${entry.check}\` authors \`llm-verification-instruction\` but ` +
          `\`llm-verification: false\` - nothing verifies its findings, so nothing reads it (${at})`
      );
    }
    if (entry["llm-verification"] === false && sweepTargetsOf(entry).length) {
      throw new Error(
        `\`${entry.check}\` authors a sweep instruction but \`llm-verification: false\` - ` +
          `its swept hints are claims only verify audits (${at})`
      );
    }
  }
}

/**
 * Assert every `asked-in`: it names a loop phase that takes a person's words or one of its
 * values (`words` or `value`), and the check is a question only a person answers (Extended
 * Manual Review - human wording alone). A phase that does not exist would route the case
 * where nothing opens it, one an agent answers with a verdict would hand a reviewer's
 * question to a model, and a case an agent screens put to a person this way would be
 * neither listed as a question nor dropped as one when the review is aborted.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertAskedIn(registry, at) {
  const phases = registry.doc["llm-phases"]?.phases ?? [];
  for (const entry of registry.allEntries()) {
    const name = entry["asked-in"];
    if (name === undefined) {
      continue;
    }
    const phase = phases.find((p) => p.name === name);
    if (phase?.answer !== "words" && phase?.answer !== "value") {
      throw new Error(
        `Registry ${at}: "${stem(entry.check)}" is asked in \`${name}\`, which is not a ` +
          "phase a person answers"
      );
    }
    // The rule sectionFor applies, read off this entry rather than asked of the registry:
    // asking would build its entry cache mid-load, before a caller can still edit the doc.
    const authored = (key) =>
      typeof entry[key] === "string" && entry[key] !== "";
    if (
      authored("instructions") ||
      authored("instructions-for-llm") ||
      !authored("instructions-for-human")
    ) {
      throw new Error(
        `Registry ${at}: "${stem(entry.check)}" is asked in \`${name}\` but is not a ` +
          "question only a person answers - it authors wording an agent is handed"
      );
    }
  }
}

/**
 * Assert the early exit's two halves agree: every check that names a reason has one to
 * name, and every reason authored is named by a check. A check names it under
 * `review-early-exit` or `review-late-exit`, and both keys count as naming it.
 *
 * Every check that aborts early comes before every check that aborts late. An early abort
 * verifies nothing, so a late finding reported before it would be counted unverified as a
 * reason the review was aborted for.
 *
 * Both directions matter, and they fail differently. A reference nothing defines would
 * abort a review and then print a bullet with nothing in it - the report would say the
 * submission could not be reviewed without saying why. A reason nothing references is
 * wording no report can reach, which is the same dead-prose failure a closed `prose-map`
 * refuses in the schema.
 * @param {Registry} registry @param {string} at
 * @returns {void}
 */
export function assertEarlyExit(registry, at) {
  const { reasons } = registry.earlyExitProse();
  const ids = Object.keys(reasons);
  const named = new Set();
  for (const entry of registry.allEntries()) {
    const early = entry["review-early-exit"];
    const late = entry["review-late-exit"];
    const aborts = early !== undefined || late !== undefined;
    assertSourceMarker(entry, "review-downgrade", aborts, at);
    assertSourceMarker(entry, "review-unbuildable", aborts, at);
    if (!aborts) {
      continue;
    }
    // One entry aborts one way: an early abort already ends the review before a late one
    // could be decided, so a second key would say two things about one finding.
    if (early !== undefined && late !== undefined) {
      throw new Error(
        `\`${entry.check}\` authors both \`review-early-exit\` and \`review-late-exit\` - ` +
          `a check aborts the review one way (${at})`
      );
    }
    // A halt is triggered by a finding this check reported at ERROR, decided once the
    // review is final. A band it cannot reach on its own would make that decision
    // depend on WHEN it is asked: `hold-or-error` resolves against the rest of the
    // review, so the loop (which asks before holds are settled) and the finished report
    // would answer differently - the question block put to a reviewer, answered, and
    // then a report declaring itself incomplete.
    if (entry.severity !== SEVERITY.ERROR && entry.severity !== AUTO_SEVERITY) {
      throw new Error(
        `\`${entry.check}\` aborts the review but is severity \`${entry.severity}\` - ` +
          `only \`error\` or \`auto\` can report one at the band a halt is decided on (${at})`
      );
    }
    const reason = early ?? late;
    assertReasonDefined(
      reason,
      `\`${entry.check}\` aborts the review for`,
      ids,
      at
    );
    // A sweep's hints are merged into the review unverified, and an early abort verifies
    // nothing. A check whose sweep could abort the review early would let one unaudited
    // hint settle the submission, so it may do one or the other, never both. A late abort
    // is decided after the sweeps and verify have run, so it may sweep.
    if (early !== undefined && sweepTargetsOf(entry).length) {
      throw new Error(
        `\`${entry.check}\` aborts the review and authors a sweep - a sweep's hints are ` +
          `merged unverified, so they may not abort a review (${at})`
      );
    }
    named.add(reason);
  }
  for (const id of ids) {
    if (!named.has(id)) {
      throw new Error(
        `\`review-early-exit\` authors \`${id}\`, which no check names, so no ` +
          `report can reach it (${at})`
      );
    }
  }
  // Asked once every entry holds on its own, so a fault of one entry is named as that fault.
  let firstLate = null;
  for (const entry of registry.allEntries()) {
    if (entry["review-early-exit"] !== undefined && firstLate !== null) {
      throw new Error(
        `\`${entry.check}\` aborts the review early but comes after \`${firstLate}\`, ` +
          `which aborts it late - every early abort comes first (${at})`
      );
    }
    if (entry["review-late-exit"] !== undefined) {
      firstLate ??= entry.check;
    }
  }
}

/**
 * Assert a marker that says something about an abort of the source archive:
 * `review-downgrade` (a review of the XPI alone cures it) or `review-unbuildable` (no build
 * can be made from the source). Only a check that aborts the review carries one, as each
 * describes that abort, and only one reading the source archive (`input: sca` or `all`), as a
 * check of the XPI says nothing about the archive or its build.
 * @param {object} entry
 * @param {string} key  The marker.
 * @param {boolean} aborts  The entry names an early-exit or late-exit reason.
 * @param {string} at
 */
function assertSourceMarker(entry, key, aborts, at) {
  if (entry[key] === undefined) {
    return;
  }
  if (!aborts) {
    throw new Error(
      `\`${entry.check}\` authors \`${key}\` but aborts no review - the marker ` +
        `describes an abort (${at})`
    );
  }
  if (entry.input !== "sca" && entry.input !== "all") {
    throw new Error(
      `\`${entry.check}\` authors \`${key}\` on \`input: ${entry.input}\` - only ` +
        `a check reading the source archive (sca or all) may carry it (${at})`
    );
  }
}

/**
 * The sweeps one registry entry authors (Registry sweepTargets): read off the entry itself,
 * so an assertion that holds the entry already asks it without going through the id index.
 * @param {?object} entry
 * @returns {{artifact: ?string, instruction: string}[]}
 */
function sweepTargetsOf(entry) {
  if (!entry) {
    return [];
  }
  const flat = entry[SWEEP_INSTRUCTION];
  if (typeof flat === "string" && flat !== "") {
    return [{ artifact: null, instruction: flat }];
  }
  return Object.entries(SWEEP_INSTRUCTIONS)
    .filter(([, key]) => typeof entry[key] === "string" && entry[key] !== "")
    .map(([artifact, key]) => ({ artifact, instruction: entry[key] }));
}

/**
 * Assert that a reason someone names is one `review-early-exit` defines.
 * @param {string} reason  The id as it was named.
 * @param {string} who  Who names it, as the message's subject.
 * @param {string[]} ids  The defined reasons.
 * @param {string} at  The registry path, for the message.
 */
function assertReasonDefined(reason, who, ids, at) {
  if (!ids.includes(reason)) {
    throw new Error(
      `${who} \`${reason}\`, which \`review-early-exit\` does not define ` +
        `(expected one of: ${ids.join(", ")}) (${at})`
    );
  }
}

/**
 * Parse a registry file into a Registry, and assert what it says about itself.
 *
 * Reading it IS asserting it: everything assertRegistry asks is decided by the yaml alone,
 * so a malformed entry, prompt, answer or heading aborts the run that read the file rather
 * than the one that happens to print the part that is wrong. A caller naming its own file -
 * the unit tests, which declare one section on purpose - has its entries asserted and the
 * document-level rules skipped.
 * @param {string} [registryPath]
 * @returns {Registry}
 */
export function loadRegistry(registryPath = DEFAULT_REGISTRY) {
  const registry = new Registry(
    YAML.parse(fs.readFileSync(registryPath, "utf8")) || {}
  );
  assertRegistry(registry, registryPath, {
    partial: registryPath !== DEFAULT_REGISTRY,
  });
  return registry;
}

/**
 * Whether --checks-only / --checks-skip leave a check in the run. The one reading of the two
 * lists, for loadChecks and for anything that has to know what the run left out. A check that
 * ends a review early (`review-early-exit`) always runs: the lists cannot reach it, so a review
 * it would stop is never carried on as one it allows.
 * @param {Registry} registry
 * @param {string} id
 * @param {{only?: string[], skip?: string[]}} selection
 * @returns {boolean}
 */
export function checkSelected(registry, id, { only, skip } = {}) {
  return (
    registry.earlyExitFor(id) !== null ||
    ((!only?.length || only.includes(id)) && !skip?.includes(id))
  );
}

/**
 * Load and filter the check modules named by the registry, GROUPED BY PHASE - a check's phase
 * is which list it lands in (its registry section), so no LoadedCheck carries one. Every phase
 * in PHASE_SECTIONS gets a list (loadRegistry has already asserted that none of their sections
 * is missing or empty, but a list can still come out empty here once the mode gate and
 * --checks-only/--checks-skip have been applied). A `check:` that names a missing module, or a
 * module without a `run` export, throws hard - a broken registry should abort the review, not
 * silently drop a check. A check whose condition fails is not loaded (conditionEligible):
 * gated here, before the import, so code-sanity's eslint dependency is not pulled in when it
 * will not run.
 * @param {Registry} registry
 * @param {object} [opts]
 * @param {string[]} [opts.only]  If set, only these ids load.
 * @param {string[]} [opts.skip]  These ids are excluded.
 * @param {boolean} [opts.eslint]  The `--eslint` flag, the `eslint` fact of a check's `when:`.
 * @param {boolean} [opts.sca]  A source code review, the `sca` fact of a check's `when:`.
 * @param {boolean} [opts.buildJudged]  The reviewer decided about the build in the
 *   build check, the `build-judged` fact.
 * @param {boolean} [opts.buildSafe]  That decision held it safe, the `build-safe` fact.
 * @param {boolean} [opts.buildAttempted]  The build check recorded a result of the agent's
 *   build, the `build-attempted` fact.
 * @param {boolean} [opts.buildReproduced]  The agent built it and the linter's comparison
 *   with the submitted XPI matched, the `build-reproduced` fact.
 * @param {boolean} [opts.vulnerableBuildSkipped]  The reviewer skipped the build of a vulnerable
 *   lock, the `vulnerable-build-skipped` fact.
 * @param {boolean} [opts.listing]  The submission folder's listing was read, the `listing`
 *   fact.
 * @param {boolean} [opts.listingTheme]  The listing says the submission is a theme, the
 *   `listing-theme` fact.
 * @param {boolean} [opts.listingPaymentKnown]  The listing stores its "requires payment" flag,
 *   true or false, the `listing-payment-known` fact.
 * @param {boolean} [opts.listingNoIcon]  The listing says the site showed no icon of its own,
 *   the `listing-no-icon` fact.
 * @param {boolean} [opts.customExperiment]  The add-on ships an Experiment that is not a
 *   published API draft, the `custom-experiment` fact.
 * @returns {Promise<Map<string, LoadedCheck[]>>}  Phase -> its checks, in registry order.
 */
export async function loadChecks(
  registry,
  {
    only,
    skip,
    eslint,
    sca,
    buildJudged,
    buildSafe,
    buildAttempted,
    buildReproduced,
    vulnerableBuildSkipped,
    listing,
    listingTheme,
    listingPaymentKnown,
    listingNoIcon,
    customExperiment,
  } = {}
) {
  const facts = checkFacts({
    sca,
    eslint,
    buildJudged,
    buildSafe,
    buildAttempted,
    buildReproduced,
    vulnerableBuildSkipped,
    listing,
    listingTheme,
    listingPaymentKnown,
    listingNoIcon,
    customExperiment,
  });
  const byPhase = new Map(Object.keys(PHASE_SECTIONS).map((p) => [p, []]));
  for (const entry of registry.checkEntries()) {
    const id = stem(entry.check);
    if (!checkSelected(registry, id, { only, skip })) {
      continue;
    }
    // The check's condition, applied HERE, before the import (the route's mode gate gates
    // in runChecks): code-sanity top-level imports the eslint dependency, so skipping it
    // before the import below avoids loading eslint when it will not run.
    if (!conditionEligible(entry, facts)) {
      continue;
    }
    // `check:` is the check id, and the module is rules/<id>.js (a stray trailing
    // ".js" in the id is tolerated by stem()).
    const file = path.join(RULES_DIR, `${id}.js`);
    if (!fs.existsSync(file)) {
      throw new Error(
        `check module not found: rules/${id}.js (referenced by "${entry.title}")`
      );
    }
    const mod = await import(pathToFileURL(file).href);
    const run = mod.default?.run ?? mod.run;
    if (typeof run !== "function") {
      throw new Error(`rules/${id}.js exports no run() function`);
    }
    // Every declarative rule about this entry - severity, input, the escalation pair, the
    // sweep trio, the default note - was asserted when the registry was READ
    // (assertRegistry), where every entry is seen whatever this run was told to check.
    byPhase.get(entry.phase).push({
      id,
      title: entry.title,
      severity: entry.severity,
      // Stamped on each finding, which carries it to verify's routing (phases.js phaseOf).
      llmVerification: registry.verifiedByLlm(id),
      // What this run was told about the bands it publishes (Registry bandOf). Carried on
      // the check because runOneCheck stamps the band and takes no registry - it is
      // exported to run a check on its own - and because a `severity: auto` check's band is
      // its own, so the declared value above cannot answer for it.
      warningsAsErrors: registry.warningsAsErrors,
      input: entry.input,
      when: entry.when === undefined ? null : parseCondition(entry.when),
      section: registry.sectionFor(id),
      // The permission-prompts token entries: registry data every check carries, read by
      // the one that scans for them. It version-filters at run time (versionInBounds) with
      // the reviewed manifest.json, so every entry is handed over here.
      permissionTokens: registry.permissionTokens(),
      run,
    });
  }
  return byPhase;
}

// Tag column width, sized to the widest "[label]" so the file column aligns. The
// note vocabulary is every VERDICT (fail/pass/unsure judgments + the note-only
// skipped/info). A check's own judgement is only ever fail/pass/unsure.
const TAG_WIDTH = Math.max(
  ...Object.values(VERDICT).map((v) => verdictLabel(v).length + 2)
);

// On an interactive screen, a fail note is red, a pass note green, and an unsure
// (escalated) note blue (skipped/info stay plain), keyed by the rendered label. A
// no-op unless the CLI enabled color (color.js).
const VERDICT_COLOR = { fail: red, pass: green, unsure: blue };

/**
 * Format one investigation note for the feed (unindented - the printer applies
 * the DETAIL indent): a padded `[label]` tag then the site (`file:line` when a
 * line is known, else `file`) and the optional item.
 * @param {?string} file  Null for a locus about the artifact rather than a file in it.
 * @param {?{line?: number}} loc
 * @param {?string} item
 * @param {import("../lib/enum.js").Verdict} verdict  A shared VERDICT. Its
 *   verdictLabel is the tag rendered here (the one place a verdict becomes text).
 * @param {string} [label]  Artifact label ("XPI"/"SCA") prepended before the site
 *   in an SCA review, else "" (an XPI review has one artifact). See report/artifact.js.
 * @returns {string}
 */
export function formatNote(file, loc, item, verdict, label = "") {
  const status = verdictLabel(verdict); // throws if not a VERDICT
  const at = loc?.line != null ? `${file}:${loc.line}` : file;
  // The dash JOINS a site to an item, so it is written only when there are two things to
  // join. A locus about the artifact rather than a file in it has no site, and the item is
  // then the whole note - not a dash with nothing on its left. The label prefixes whatever
  // is left, because it says which artifact the note is about, not where in one.
  const body = [at, item].filter(
    (x) => x !== null && x !== undefined && x !== ""
  );
  const line =
    `• ${`[${status}]`.padEnd(TAG_WIDTH)} ` +
    `${label ? `[${label}] ` : ""}${body.join(" - ")}`;
  return (VERDICT_COLOR[status] ?? ((s) => s))(line.trimEnd());
}

/**
 * Whether a registry entry's ROUTE runs in the current review REVIEW_MODE: an `input` in
 * SCA_ONLY_INPUTS names an artifact that exists only in a source-code-archive review
 * (--sca-extracted), so such a check runs there and nowhere else. Nothing is declared for that
 * case, so nothing can be declared wrongly. What a route cannot say is the check's condition
 * (conditionEligible).
 *
 * Exported because it IS the answer, not a step towards one: the pin that says where each
 * check runs has to ask the rule the review asks, or it pins a copy of the rule instead.
 * @param {{input?: string}} entry
 * @param {boolean} inScaMode
 * @returns {boolean}
 */
export function modeEligible(entry, inScaMode) {
  if (SCA_ONLY_INPUTS.has(entry.input)) {
    return inScaMode;
  }
  return true;
}

/**
 * Whether a registry entry runs given the run's facts, per its `when:` condition (over
 * CHECK_FACTS): a check with none runs wherever its route does. It says what a route
 * cannot. xpi-lock-file-missing and xpi-lock-file-invalid ask what pins a shipped vendored
 * copy, so they run only where the review TARGET is the built XPI (`NOT sca`): their route
 * is `input: xpi`, the artifact they judge, but the built XPI is analysed in both modes, and
 * only the review target has a vendor reading (src/review/products.js). A source archive
 * asks that question of the tree it installs, in the two sca lock checks. code-sanity runs
 * only under --eslint (`eslint`).
 *
 * Exported for the same reason as modeEligible: the pins ask the rule the review asks.
 * @param {{when?: string|object|null}} entry  As authored (a string) or loaded (parsed).
 * @param {Set<string>} facts  The run's facts (checkFacts).
 * @returns {boolean}
 */
export function conditionEligible(entry, facts) {
  if (entry.when === undefined || entry.when === null) {
    return true;
  }
  const tree =
    typeof entry.when === "string" ? parseCondition(entry.when) : entry.when;
  return holds(tree, facts);
}

/**
 * The facts a check's condition reads in a run: each of CHECK_FACTS that holds.
 * @param {{sca?: boolean, eslint?: boolean, buildJudged?: boolean, buildSafe?: boolean,
 *   buildAttempted?: boolean, buildReproduced?: boolean,
 *   vulnerableBuildSkipped?: boolean, listing?: boolean, listingTheme?: boolean,
 *   listingPaymentKnown?: boolean, listingNoIcon?: boolean,
 *   nativeMessagingDeclared?: boolean, customExperiment?: boolean}} run
 * @returns {Set<string>}
 */
export function checkFacts({
  sca,
  eslint,
  buildJudged,
  buildSafe,
  buildAttempted,
  buildReproduced,
  vulnerableBuildSkipped,
  listing,
  listingTheme,
  listingPaymentKnown,
  listingNoIcon,
  nativeMessagingDeclared,
  customExperiment,
} = {}) {
  return new Set(
    [
      sca ? "sca" : null,
      eslint ? "eslint" : null,
      buildJudged ? "build-judged" : null,
      buildSafe ? "build-safe" : null,
      buildAttempted ? "build-attempted" : null,
      buildReproduced ? "build-reproduced" : null,
      vulnerableBuildSkipped ? "vulnerable-build-skipped" : null,
      listing ? "listing" : null,
      listingTheme ? "listing-theme" : null,
      listingPaymentKnown ? "listing-payment-known" : null,
      listingNoIcon ? "listing-no-icon" : null,
      nativeMessagingDeclared ? "native-messaging-declared" : null,
      customExperiment ? "custom-experiment" : null,
    ].filter(Boolean)
  );
}

/**
 * Whether a check's condition lets it run in some review of this mode, under any value of
 * every other fact.
 * @param {object} entry
 * @param {boolean} sca
 * @returns {boolean}
 */
function mayRunInMode(entry, sca) {
  const others = CHECK_FACTS.filter((fact) => fact !== "sca");
  const runs = Array.from(
    { length: 2 ** others.length },
    (_, held) =>
      new Set([
        ...(sca ? ["sca"] : []),
        ...others.filter((_, i) => (held >> i) & 1),
      ])
  );
  return runs.some((facts) => conditionEligible(entry, facts));
}

/**
 * The ctx a check runs on: the sibling for its declared `input` artifact. The ONE place
 * artifact routing is decided, so no caller can route differently. Routing is TOTAL and
 * explicit: there is no default artifact to fall through to - `source` is a first-class
 * sibling like the rest.
 *
 * A check declares an `input` and reads ONLY its routed ctx.artifact - it has no way to
 * reach another artifact. What `input` resolves to, per review mode:
 *
 *     input \ mode | SCA (readable source + built XPI) | XPI review (one artifact)
 *     -------------+----------------------------------+--------------------------
 *     source       | siblings.source = readable source| siblings.source (the XPI)
 *     xpi          | siblings.xpi = the built XPI      | siblings.xpi (the XPI)
 *     sca          | siblings.sca = the source archive | (sca-only)
 *     all          | siblings.all = xpi + sca          | siblings.all = xpi, sca null
 *
 * In an XPI review there is a single artifact, so siblings.source and siblings.xpi are the
 * SAME ctx (the pipeline aliases siblings.source to xpiCtx). A declared `input` with no
 * matching sibling (e.g. a stray `input: sca` in XPI mode) THROWS rather than silently
 * running on the wrong artifact.
 * @param {LoadedCheck} check
 * @param {Record<string, RunContext>} siblings  Keyed by input value (source/xpi/sca/all).
 * @returns {RunContext}
 */
export function routeCtx(check, siblings) {
  // No `input` => the review-level source ctx. The registry schema requires an input on every
  // check, so this is a floor, not a routing rule.
  if (check.input === undefined) {
    return siblings.source;
  }
  const ctx = siblings[check.input];
  if (!ctx) {
    throw new Error(
      `routeCtx: no ctx for input "${check.input}" (check ${check.id}) - a declared ` +
        "input must have a sibling (modeEligible keeps an input:sca check out of XPI mode)."
    );
  }
  return ctx;
}

/**
 * The ctx a rule RAN on, recovered from its id.
 *
 * For a post-pass that needs the artifact's FILE LIST - the folder collapse, and the
 * pipeline recording what a sweep will be about - because once findings come back as a
 * flat list carrying only a ruleId, the check -> ctx binding routeCtx enforced is gone.
 *
 * NOT for labelling a finding. A finding carries the artifact it is in, answered by the
 * holder that minted its locus, which is not always the artifact the check ran on: a
 * check reporting into the shipped manifest.json reports into one it was not routed to.
 * Asking here instead would give the route's answer and overrule the true one.
 * @param {Registry} registry
 * @param {string} ruleId
 * @param {Record<string, RunContext>} siblings
 * @returns {RunContext}
 */
export function ctxForRule(registry, ruleId, siblings) {
  const input = registry.inputFor(ruleId);
  const ctx = siblings[input];
  if (!ctx) {
    // A by-hand entry declares `input: none` and runs nothing, so it never has a ctx to
    // recover. A check that ran always does, because routing is total. Either way an
    // undefined here would be read as "no files" by the caller and quietly change what a
    // post-pass sees.
    throw wiringError(
      `ctxForRule("${ruleId}") has input "${input}", which no sibling answers - only a ` +
        "check that RAN has a ctx to recover, and a by-hand entry is not one"
    );
  }
  return ctx;
}

/**
 * Run the selected checks. A check returns its verdicts as findings, and may also
 * return `escalations` (cases it could not settle), which this orchestrator - the sole
 * authority on manual review - repacks as manual items via escalation.js. Every finding
 * is stamped with the owning check's id and severity (the registry entry is the source
 * of severity, unless it declares `auto`). A check that throws ends the run.
 *
 * One boolean selects which checks run: `earlyExit` true runs only the checks that end a
 * review early (`review-early-exit`), false every check but those. Both runs read the same
 * ctx, and a path runs each at most once. Whether the early-exit run passed - none of its
 * checks reported an error - is its caller's to read.
 *
 * One path prints one Activity section and one [i/total] count across both runs: the
 * early-exit run counts every check of both, and hands back the count (`activity`) for the
 * run after it to go on with. A run handed no count counts its own checks alone.
 * @param {Registry} registry
 * @param {{only?: string[], skip?: string[], eslint?: boolean, earlyExit: boolean,
 *   activity?: {done: number, total: number}}} opts
 *   `only`/`skip`/`eslint` thread to loadChecks (the `--eslint` opt-in gates code-sanity).
 * @param {Record<string, RunContext>} siblings  The artifact contexts, keyed by the `input`
 *   that routes to each: `source` = the review target (readable source in SCA, the XPI in an
 *   XPI review), `xpi` = the shipped XPI, `sca` = the source archive. Consumed via routeCtx
 *   (the matrix is documented there).
 * @returns {Promise<{findings: object[],
 *   manualItems: {ruleId: string, item: ?string, section: ?string}[],
 *   checksRun: object[], activity: {done: number, total: number}}>}  Every finding and
 *   manual item, the checks that ran (for meta.checksRun), and the count so far.
 */
export async function runChecks(registry, opts, siblings) {
  // `siblings` is the whole set of routing ctxs, keyed by input value. There is no separate
  // review-target argument. The review-level state (the base feed note) is the same on
  // every sibling, so read it off the review TARGET and name it once here. `source` is
  // required - routing is total, so a siblings map without it is a caller bug, not a run
  // to default around.
  const targetCtx = siblings?.source;
  if (!targetCtx) {
    throw new Error(
      "runChecks: siblings.source is required (the review-target ctx)."
    );
  }
  const byPhase = await loadChecks(registry, opts);
  // The mode gate (modeEligible) reads the route, then the flag. A gated-out check never runs
  // and never appears in the feed or meta.checksRun.
  const inScaMode = targetCtx.mode?.sca;
  const eligible = (byPhase.get("deterministic") ?? []).filter((c) =>
    modeEligible(c, inScaMode)
  );
  const checks = eligible.filter(
    (c) => (registry.earlyExitFor(c.id) !== null) === opts.earlyExit
  );
  // The whole-review count, for the [i/total] feed counter. A review an early exit stops
  // ends short of it, and the counter says where.
  const activity = opts.activity ?? {
    done: 0,
    total: opts.earlyExit ? eligible.length : checks.length,
  };
  const findings = [];
  const manualItems = [];
  // Let checks narrate the file:line sites they investigated (network loads,
  // eval, HTML sinks) to the feed with their per-site verdict, so a reviewer has
  // a trail regardless of the finding. The format is owned here (formatNote), and
  // checks emit only {file, loc, item, verdict}. Lines nest under the check's
  // [i/N] line above.
  // A note carries the same locus a finding does, so the feed and the report below it
  // cannot disagree about a path or about which artifact it is in. artifactLabel prepends
  // [XPI]/[SCA] in a source review only. One artifact needs no telling apart.
  const note = (at, item, verdict) => {
    // A LOCUS, always - the one a finding would carry, minted by whatever holds the file
    // (src/addon/load.js `at`, and the shipped manifest.json record). Checked before the
    // try below, and thrown past it: a bad locus is this file's contract broken, not a
    // cosmetic feed problem, and swallowing it is how a note claiming the wrong line
    // reached 119 fixtures unnoticed.
    assertLocus(at, "ctx.note");
    try {
      const label = artifactLabel({
        artifact: at.artifact,
        mode: targetCtx.mode,
      });
      // The note is composed by ~145 call sites out of paths and submission
      // text. Made safe here, once, rather than at each of them - and on the
      // PARTS, so the feed's own colouring downstream is untouched.
      progress(
        formatNote(
          // Through displayLine whatever it is: a locus with no file is about the
          // artifact as a whole and renders as no site at all, which is what displayText
          // makes of it - skipping the call puts the word "null" on the line.
          displayLine(at.file),
          at.file === null ? null : at.loc,
          item == null ? item : displayLine(item),
          verdict,
          label
        ),
        FEED.DETAIL
      );
    } catch (err) {
      // A cosmetic feed note must never drop a check's findings - formatNote's
      // throw still guards the contract for its unit test and direct callers.
      debug(`feed note skipped: ${err.message}`);
    }
  };
  // Heading for the live activity feed, matching the report's section style. A
  // no-op when progress is off (JSON, the golden harness), so goldens are
  // unaffected.
  if (activity.done === 0) {
    progress("── Activity ──");
    progress("");
  }
  const checksRun = [];
  for (const check of checks) {
    // Route the check to its declared input artifact - the ONE place the choice is
    // made (routeCtx, also asked directly by the routing tests). The check reads
    // only its ctx.artifact and has no way to reach another artifact.
    const checkCtx = routeCtx(check, siblings);
    // One note for every check: it takes a locus and reads the artifact off it, so there
    // is nothing per-check to bind it to.
    checkCtx.note = note;
    activity.done += 1;
    const out = await runOneCheck(
      checkCtx,
      check,
      `[${activity.done}/${activity.total}]`
    );
    findings.push(...out.findings);
    manualItems.push(...out.manualItems);
    checksRun.push(check);
    // No check after one that aborts early runs, and nothing it would have asked for is
    // computed.
    if (abortsReview(registry, check.id, out.findings)) {
      break;
    }
  }

  // Condense the unused-files report: when every packaged file under a folder is unused,
  // collapse it to the top-most such folder. Output-only, after every check has scanned every
  // file. Applied separately to findings and manual escalations so certainty is not mixed. It
  // is handed a RESOLVER (filesOfRule), not a file list: ctxForRule is the one answer to
  // which artifact a rule RAN on, so nothing here picks one and none can be picked wrongly.
  // It is not where the label comes from - a finding carries what its holder minted.
  const filesOfRule = (ruleId) => [
    ...ctxForRule(registry, ruleId, siblings).artifact.files.keys(),
  ];
  collapseUnusedFolders(findings, filesOfRule);
  collapseUnusedFolders(manualItems, filesOfRule);

  return { findings, manualItems, checksRun, activity };
}

/**
 * Whether a check's findings stop the review: an error from a check naming an early-exit
 * reason (src/report/early-exit.js) settles the submission. Read off the stamped severity,
 * the band the report will show. A case a check only escalates aborts later, if at all,
 * once someone reports it - that is the review loop's to decide (src/report/loop.js).
 * A check naming a late-exit reason (lateExitFor), the default, stops nothing here: every
 * check runs.
 */
export function abortsReview(registry, checkId, findings) {
  return Boolean(
    registry.earlyExitFor(checkId) &&
    findings.some((f) => f.severity === SEVERITY.ERROR)
  );
}

/**
 * Run one loaded check and return its findings + manual refs, stamping each
 * finding with the check's id and severity. This is the per-check body of
 * runChecks, extracted so a check can also be run on its own, outside the loop.
 * Identical behavior either way: a check's `escalations` route to
 * manual review through escalation.js, and a check that throws ends the run.
 * @param {RunContext} ctx
 * @param {LoadedCheck} check
 * @param {string} label  The feed prefix before the id, e.g. "[3/12]".
 * @returns {Promise<{findings: object[], manualItems: object[]}>}
 * @throws {import("../lib/errors.js").LinterError}  The check threw, or broke a contract.
 */
export async function runOneCheck(ctx, check, label) {
  progress(`${label} ${check.id}`, FEED.STEP);
  const findings = [];
  const manualItems = [];
  let result;
  // A check that throws is the linter being wrong, as a broken contract below is (the return
  // shape, the declared severity): the review it is part of would be missing that check, so
  // the run ends with exit 2 and publishes nothing. The try wraps the check's own body only,
  // so the message can name the check.
  try {
    result = await check.run(ctx, check);
  } catch (err) {
    // Already classed (a dead network route, a check reading data never generated for its
    // artifact): its own message says what happened.
    rethrowIfFatal(err);
    debug(`[registry] ${check.id} threw: ${err?.stack ?? err?.message ?? err}`);
    const fatal = wiringError(
      `the "${check.id}" check threw: ${err?.message ?? err}`
    );
    fatal.cause = err;
    throw fatal;
  }
  // ONE return shape: an object, { findings, escalations }, each part a list or left out.
  // A bare array is refused rather than read as findings, because that shorthand made the
  // two lanes look optional: a rule that grew an escalation path and kept returning its
  // findings array lost every escalation silently, with nothing to catch it - `expect`
  // cannot assert an escalation, so only a golden covering that fixture would have noticed.
  // Nothing at all is refused too: a check that lost its `return` would otherwise read as a
  // clean one.
  const broken = brokenShape(result);
  if (broken) {
    throw wiringError(
      `${check.id} returned ${broken} - a check returns { findings, escalations }, ` +
        "each a list or left out"
    );
  }
  const produced = [...(result.findings ?? [])];
  const escalations = result.escalations ?? [];
  if (escalations.length) {
    // Cases a person must inspect, straight to manual review.
    manualItems.push(...manualEscalations(check, escalations).manualItems);
  }
  if (check.severity === NO_SEVERITY && produced.length) {
    // The entry says this check emits no findings, so there is no band to stamp. A
    // finding here would otherwise be published at an invented severity - the exact
    // silent auto-reject the declaration exists to prevent. Fail loudly instead.
    throw wiringError(
      `${check.id} is severity:none but emitted ${produced.length} finding(s) - ` +
        "give the entry a concrete severity, or return only escalations"
    );
  }
  const auto = check.severity === AUTO_SEVERITY;
  // Provisional: hold is what this check knows on its own. resolveHolds settles it
  // against the rest of the review once every check has run.
  const stamp =
    check.severity === HOLD_OR_ERROR ? SEVERITY.HOLD : check.severity;
  for (const f of produced) {
    f.ruleId = check.id;
    if (check.llmVerification === false) {
      f.llmVerification = false;
    }
    if (!auto) {
      // Fixed severity: the entry is the sole authority. Whatever the check
      // may have set on f.severity is ignored (overwritten) here.
      f.severity = stamp;
    } else if (!isConcreteSeverity(f.severity)) {
      // The severity:auto case - the check owns each finding's severity, but
      // it must produce a concrete one. A missing/invalid value is a check
      // bug. Fail safe to error (the report consumers all assume a concrete
      // severity).
      debug(
        `[registry] ${check.id} is severity:auto but emitted ${JSON.stringify(
          f.severity
        )} - defaulting to error`
      );
      f.severity = SEVERITY.ERROR;
    }
    // The other of the two moments a band is handed out (bandUnder). HERE rather than on
    // the stamp above, because that is the only point both branches have reached their
    // final value: a `severity: auto` check owns each finding's band - a moderate advisory
    // is a warning of the check's own making (src/lib/vuln-findings.js) - and the entry
    // says nothing about it.
    f.severity = bandUnder(f.severity, check.warningsAsErrors);
    findings.push(f);
  }
  return { findings, manualItems };
}

/**
 * What is wrong with a check's return value, as words, or null where it has the one shape: an
 * object whose `findings` and `escalations` are each a list or left out.
 * @param {*} result
 * @returns {?string}
 */
function brokenShape(result) {
  if (Array.isArray(result)) {
    return "an array";
  }
  if (result === null || typeof result !== "object") {
    return result === null ? "null" : typeof result;
  }
  const part = ["findings", "escalations"].find(
    (name) => result[name] !== undefined && !Array.isArray(result[name])
  );
  return part ? `${part} that are not a list` : null;
}
