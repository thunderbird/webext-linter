// The REVIEW LOOP's authored text, checked the way it will be read: a phase the linter
// hands out one per pass, plus the four texts the linter itself owns.
//
// Every test here mutates a freshly loaded registry and asserts the LOAD refuses it. That
// is the whole point of the file: this text reaches an agent verbatim, nothing downstream
// reads it back, and a run that prints a prompt with a hole in it produces a review that
// looks finished. Each rule below is one way that can happen.
import test from "node:test";
import assert from "node:assert/strict";
import { stepsOf, valuesOf } from "../../src/report/phases.js";
import {
  callsOf,
  namesOf,
  parseCondition,
} from "../../src/checks/condition.js";
import {
  loadRegistry,
  assertAskedIn,
  assertSentOnTo,
  assertAskHint,
  assertNeedsOtherFileFinding,
  assertPhases,
  assertEntries,
  assertRequiredSections,
} from "../../src/checks/registry.js";

const fresh = () => loadRegistry();
// Production asks the SHAPE first (registry-schema.js, via assertEntries) and then the
// rules that read one value against another (assertPhases). Ask both here, in that order,
// so a case lands wherever it belongs without this file having to know which.
const check = (registry) => {
  assertEntries(registry, "t.yaml");
  assertPhases(registry, "t.yaml");
};
const phaseNamed = (registry, name) =>
  registry.doc["llm-phases"].phases.find((p) => p.name === name);

test("the shipped registry's phases load and are whole", () => {
  const p = fresh().llmPhases();
  for (const key of ["frame", "handover", "refused"]) {
    assert.equal(typeof p[key], "string", key);
    assert.ok(p[key].length > 0, key);
  }
  for (const name of ["decision", "built", "ask"]) {
    assert.ok(p.waiting(name).length > 0, name);
  }
  // The preamble is parts, loaded like steps: text, and a parsed condition or none.
  assert.ok(p.preamble.length > 0, "the preamble has parts");
  for (const part of p.preamble) {
    assert.ok(part.text.length > 0);
    assert.ok(part.when === null || typeof part.when === "object");
  }
  assert.ok(p.phases.length > 0, "at least one phase");
  for (const phase of p.phases) {
    assert.equal(typeof phase.name, "string");
    assert.equal(typeof phase.intro, "string");
    assert.ok(Array.isArray(phase.verbs));
    assert.ok(phase.steps.length > 0, `${phase.name} has steps`);
    for (const step of phase.steps) {
      assert.equal(typeof step.text, "string");
      assert.ok(step.text.length > 0);
      // A parsed condition, or null for a step printed in every run - one shape, so one
      // filter handles every step.
      assert.ok(step.when === null || typeof step.when === "object");
      assert.equal("skip" in step || "run" in step, false);
    }
  }
});

// Each placeholder is the ONLY way its value reaches the agent. A handover with no
// {{command}} leaves it holding a decision and no way to hand it back. A frame with no
// {{review}} names no file at all. Neither is visible by reading the prose.
test("a linter-owned text that loses its placeholder is refused", () => {
  // The preamble names no value at all - it is too early, and a path with no step behind
  // it reads as an assignment. The phase that READS the add-on names what to read.
  for (const [key, slot] of [
    ["frame", "{{review}}"],
    ["handover", "{{command}}"],
    ["refused", "{{problem}}"],
  ]) {
    const registry = fresh();
    const doc = registry.doc["llm-phases"];
    assert.ok(doc[key].includes(slot), `${key} carries ${slot} as shipped`);
    doc[key] = doc[key].replace(slot, "somewhere");
    assert.throws(
      () => check(registry),
      new RegExp(`\`${key}\` carries no `),
      key
    );
  }
});

test("a missing linter-owned text is refused by name", () => {
  for (const key of [
    "preamble",
    "frame",
    "handover",
    "waiting",
    "refused",
    "prose-style",
    "reading-rule",
  ]) {
    const registry = fresh();
    delete registry.doc["llm-phases"][key];
    assert.throws(
      () => check(registry),
      new RegExp(`authors no \`${key}\``),
      key
    );
  }
});

// An error whose message carries `text`.
const saying = (text) => (err) => err.message.includes(text);

// Only `ask` hands out a batch, so only its waiting entry says how many questions follow,
// and it must: a count in any other line would be one nobody computed.
test("only the ask waiting line counts its questions", () => {
  const uncounted = fresh();
  uncounted.doc["llm-phases"].waiting.next.ask = "the manual review questions";
  assert.throws(
    () => check(uncounted),
    saying("`waiting` entry `next.ask` carries no {{count}}")
  );
  const elsewhere = fresh();
  elsewhere.doc["llm-phases"].waiting.next.built =
    "the {{count}} build questions";
  assert.throws(
    () => check(elsewhere),
    saying("`waiting` entry `next.built` carries {{count}} - only `ask`")
  );
  const inText = fresh();
  inText.doc["llm-phases"].waiting.text =
    'Reply "next" for {{count}}: {{next}}.';
  assert.throws(() => check(inText), saying("`waiting` carries {{count}}"));
});

// The waiting line is appended to the block a turn-ending prompt shows, so the reviewer
// reads it as the end of that block. Two phases of the loop end the turn, and so does the
// restart prompt, a prompt of its own outside the phases.
test("the shipped turn-ending prompts are the three questions that show a block", () => {
  const p = fresh().llmPhases();
  assert.equal(
    p.waiting("ask", 12),
    'Reply "next" to continue the review with the 12 manual review questions.'
  );
  assert.deepEqual(
    p.phases.filter((phase) => phase.endsTurn).map((phase) => phase.name),
    ["built", "ask"]
  );
  assert.equal(p.restart.name, "downgrade");
  assert.equal(p.restart.endsTurn, true);
});

test("a blank waiting line is refused", () => {
  const registry = fresh();
  registry.doc["llm-phases"].waiting.text = "  ";
  assert.throws(() => check(registry), saying("`waiting`"));
});

// The waiting line names what the reply leads to, so every block it ends needs that named,
// and a named step no block ends with is a drafting error.
test("a turn-ending phase with no next step is refused", () => {
  const registry = fresh();
  delete registry.doc["llm-phases"].waiting.next.built;
  assert.throws(
    () => check(registry),
    saying("phase `built` ends the turn but `waiting` has no `next` entry")
  );
});

test("a next step for no block is refused", () => {
  const registry = fresh();
  registry.doc["llm-phases"].waiting.next.settle = "the settling";
  assert.throws(
    () => check(registry),
    saying("`next` entry for `settle`, which is neither `decision`")
  );
});

// The block is the turn-ending phase's FIRST step, past a wait for spawned agents: the turn
// ends on it, so nothing of the phase is asked or handed back before the reviewer has read
// it. A question phase may end the turn that way.
test("a turn-ending phase shows its block", () => {
  const asking = fresh();
  phaseNamed(asking, "built")["ends-turn"] = true;
  assert.doesNotThrow(() => check(asking), "a question phase may end the turn");

  const blockless = fresh();
  for (const step of phaseNamed(blockless, "ask").steps) {
    step.text = step.text.replace("{{details}}", "the block");
  }
  assert.throws(
    () => check(blockless),
    saying(
      "phase `ask` ends the turn but shows no {{buildDetails}} or {{details}}"
    )
  );

  const verifying = fresh();
  phaseNamed(verifying, "verify")["ends-turn"] = true;
  assert.throws(
    () => check(verifying),
    saying("phase `verify` ends the turn but shows no")
  );

  const notTrue = fresh();
  phaseNamed(notTrue, "ask")["ends-turn"] = "yes";
  assert.throws(() => check(notTrue), saying("non-boolean `ends-turn`"));
});

// The rule that stops a phase from being half-authored in two directions at once. A verb
// the phase accepts but words nowhere is one an entry offers with nothing to choose on. A
// verb worded but not accepted is one the agent is refused for using after being told
// what it means. Reading either half alone shows nothing wrong.
test("a phase's verbs are checked against its own wordings, both ways", () => {
  const unworded = fresh();
  phaseNamed(unworded, "verify").verbs.push("cleared");
  assert.throws(
    () => check(unworded),
    /accepts `cleared` but its `verb-prose` says nothing about it/
  );

  const unaccepted = fresh();
  const settle = phaseNamed(unaccepted, "settle");
  settle.verbs = settle.verbs.filter((v) => v !== "ask");
  assert.throws(
    () => check(unaccepted),
    /words `ask` in its `verb-prose` but does not accept it/
  );

  // The variant wording is optional, but an authored one must be prose like the rest.
  const blank = fresh();
  phaseNamed(blank, "settle")["verb-prose"].reported["says-when-last-resort"] =
    "  ";
  assert.throws(() => check(blank), /missing or empty `says-when-last-resort`/);
});

test("a verb no verdict knows is refused", () => {
  const registry = fresh();
  phaseNamed(registry, "verify").verbs.push("maybe");
  assert.throws(() => check(registry), /not a verdict this review knows/);
});

test("a phase missing its own parts is refused by name", () => {
  const noName = fresh();
  delete phaseNamed(noName, "verify").name;
  assert.throws(() => check(noName), /phases` entry \d+ .* authors no `name`/);

  const twice = fresh();
  phaseNamed(twice, "settle").name = "verify";
  assert.throws(() => check(twice), /authors `verify` twice/);

  // Empty is how a phase says it needs none. ABSENT is an author who forgot to decide.
  const noIntro = fresh();
  delete phaseNamed(noIntro, "spawn").intro;
  assert.throws(() => check(noIntro), /authors no `intro`/);

  const noVerbs = fresh();
  delete phaseNamed(noVerbs, "ask").verbs;
  assert.throws(() => check(noVerbs), /authors no `verbs`/);

  const noSteps = fresh();
  phaseNamed(noSteps, "verify").steps = [];
  assert.throws(() => check(noSteps), /authors no `steps`/);
});

// The prompt numbers what survives its markers, so an authored number renders twice - and
// a marker the run cannot evaluate would print the step unconditionally.
test("a step that numbers itself, or carries a marker nothing answers, is refused", () => {
  const numbered = fresh();
  phaseNamed(numbered, "verify").steps[0].text = "1. Verify every entry.";
  // Named by its phase and its place in that phase's steps - the list it is actually in.
  assert.throws(
    () => check(numbered),
    /llm-phases \(t\.yaml\) phase `verify` step 1 numbers itself/
  );

  // A condition naming a fact nothing answers would be false in every run.
  const unknown = fresh();
  phaseNamed(unknown, "ask").steps[0].when = "NOT aborted AND nonsense";
  assert.throws(
    () => check(unknown),
    /is conditioned on `nonsense`, which this prompt does not know/
  );

  const unparsed = fresh();
  phaseNamed(unparsed, "ask").steps[0].when = "NOT aborted AND";
  assert.throws(
    () => check(unparsed),
    /`when` that does not parse: expected a name/
  );

  // The markers `when:` replaced are refused, not read as a step printed in every run.
  for (const key of ["skip", "run"]) {
    const stale = fresh();
    phaseNamed(stale, "ask").steps[0][key] = "aborted";
    assert.throws(
      () => check(stale),
      new RegExp(`authors \`${key}\`, which this prompt cannot act on`),
      key
    );
  }
});

test("the loop's phases are refused outright when absent", () => {
  // Present but unusable is its shape's answer. GONE is presence, asked once of a whole
  // registry - the shape pass says nothing about a section nobody authored.
  const unusable = fresh();
  unusable.doc["llm-phases"] = "prose, not a mapping";
  assert.throws(() => check(unusable), /authors no loop prompts/);

  const gone = fresh();
  delete gone.doc["llm-phases"];
  assert.throws(
    () => assertRequiredSections(gone.doc, "t.yaml"),
    /the section "llm-phases" is missing/
  );

  const noPhases = fresh();
  delete noPhases.doc["llm-phases"].phases;
  assert.throws(() => check(noPhases), /authors no `phases`/);
});

// No step that starts an agent waits for it, and each says so in the SAME words: two
// instructions a reader has to tell apart would be two things to interpret. The phase's
// last step waits for the sweep agents, whose replies this pass hands back.
//
// Each step also has to stand alone: each carries a marker, so any of them can be the only
// one printed, and a step referring to another that did not print is an instruction about
// nothing.
test("no spawn step waits for its agent, and the last step waits for the sweep agents", () => {
  const spawn = phaseNamed(fresh(), "spawn");
  // Found by the facts its condition reads, not by position.
  const by = (...facts) =>
    spawn.steps.find(
      (x) =>
        x.when &&
        facts.every((f) => namesOf(parseCondition(x.when)).includes(f)) &&
        x.text.startsWith("Spawn")
    );
  const UNATTENDED =
    "Do not wait for it. When it comes back, write its reply unchanged, exactly as it returned it, to";

  // The report agent and both sweep agents start, and none is waited for. The build report
  // is written before the review starts (the build check), so no spawn step asks for one.
  const starts = [by("llm-skip-summary"), by("sweep-xpi"), by("sweep-sca")];
  for (const step of starts) {
    assert.ok(step.text.includes(UNATTENDED), step.text.slice(0, 60));
    assert.doesNotMatch(step.text, /Wait for it/);
  }
  assert.ok(
    !spawn.steps.some((x) => x.text.includes("{{build}}")),
    "no spawn step writes the build report"
  );
  // Each sweep agent is handed its own tree's request, inline and nothing else, and the
  // step names the file its reply is written to.
  const sweeps = starts.slice(1);
  assert.match(sweeps[0].text, /\{\{sweepXpi\}\}/);
  assert.match(sweeps[0].text, /\{\{sweepXpiAnswers\}\}/);
  assert.match(sweeps[1].text, /\{\{sweepSca\}\}/);
  assert.match(sweeps[1].text, /\{\{sweepScaAnswers\}\}/);
  // The wait is the last step, printed wherever a sweep agent was started.
  const last = spawn.steps.at(-1);
  assert.deepEqual(namesOf(parseCondition(last.when)).sort(), [
    "aborted",
    "sweep-sca",
    "sweep-xpi",
  ]);
  assert.match(
    last.text,
    /wait until every sweep agent you started has come back/
  );
  assert.match(last.text, /do not start verifying/);

  // Nothing leans on a sibling having printed.
  for (const step of spawn.steps) {
    assert.doesNotMatch(
      step.text,
      /\b(the (step|agents) (above|below)|spawned above)\b/,
      `a spawn step refers to another: ${step.text.slice(0, 60)}`
    );
  }
});

// A phase declares what one of its entries is answered WITH, beside the vocabulary that
// answer may use. The two are one decision in two halves - a `verdict` phase names the
// verbs it accepts, and every other kind accepts none - so a pair that disagrees is refused
// here rather than when a hand-back first arrives, which may be never.
//
// It is read as DATA everywhere the loop asks "what shape is this entry, and what may come
// back": src/report/handback.js entriesFor and answersOf, src/report/loop.js issue and
// accept. A phase renamed in the yaml keeps its shape. Nothing infers it from the name.
test("a phase declares the kind of answer its entries take", () => {
  assert.deepEqual(
    fresh()
      .llmPhases()
      .phases.map((p) => [p.name, p.answer, p.verbs.length]),
    [
      ["built", "value", 0],
      ["spawn", "hints", 0],
      ["verify", "verdict", 2],
      ["settle", "verdict", 3],
      ["read-source", "words", 0],
      ["ask", "words", 0],
      ["close", "end", 0],
    ]
  );

  const missing = fresh();
  delete phaseNamed(missing, "verify").answer;
  assert.throws(() => check(missing), /authors no `answer`/);

  // A NAMED kind that is not one: the closed set is what says so, and it says which.
  const unknown = fresh();
  phaseNamed(unknown, "verify").answer = "verdicts";
  assert.throws(
    () => check(unknown),
    /invalid `answer` "verdicts" \(expected one of: hints, verdict, words, value, end\)/
  );

  // A verdict phase with nothing to say back, and a phase that names a verb nobody will
  // ever be offered: both halves of the pair, both refused.
  const noVocabulary = fresh();
  phaseNamed(noVocabulary, "verify").verbs = [];
  assert.throws(
    () => check(noVocabulary),
    /answers with `verdict` but accepts `` - only a `verdict` phase names verbs/
  );

  for (const name of ["ask", "spawn"]) {
    const stray = fresh();
    phaseNamed(stray, name).verbs = ["reported"];
    assert.throws(
      () => check(stray),
      /but accepts `reported` - only a `verdict` phase names verbs/,
      name
    );
  }
});

// ---- process values ----

/** A registry with one process-value phase ahead of the closing one, the way the loop
 *  authors one: values with an id, a label and a description, one of them reporting a
 *  check that aborts the review. */
function withValuePhase(extra = {}) {
  const registry = fresh();
  const phases = registry.doc["llm-phases"].phases;
  phases.splice(phases.length - 1, 0, {
    name: "safety",
    answer: "value",
    verbs: [],
    intro: "",
    steps: [{ text: "Judge the build." }],
    values: [
      { value: "safe", label: "Safe", description: "nothing remote" },
      {
        value: "unsafe",
        label: "Unsafe",
        description: "something remote",
        reports: "build-reproduces-xpi",
      },
    ],
    ...extra,
  });
  return registry;
}

// A value may be offered under a condition, read with the facts a step is printed by, so an
// answer that means nothing in this review is not offered in it. The condition is checked as
// a step's is, and a phase always keeps one value it offers in every run.
test("a process value may be offered under a condition, checked as a step's is", () => {
  const conditioned = withValuePhase();
  phaseNamed(conditioned, "safety").values[1].when = "NOT build-guarded";
  check(conditioned);
  const loaded = conditioned
    .llmPhases()
    .phases.find((p) => p.name === "safety");
  const offered = (run) => valuesOf(loaded, run).map((v) => v.value);
  assert.deepEqual(offered({}), ["safe", "unsafe"]);
  assert.deepEqual(offered({ "build-guarded": true }), ["safe"]);

  for (const [when, refused] of [
    ["NOT", /value `unsafe` has a `when` that does not parse/],
    [
      "no-such-fact",
      /value `unsafe` is conditioned on `no-such-fact`, which this prompt does not know/,
    ],
    [
      "value(nowhere, safe)",
      /value `unsafe` reads `value\(nowhere, safe\)`, but no phase of this prompt returns/,
    ],
  ]) {
    const bad = withValuePhase();
    phaseNamed(bad, "safety").values[1].when = when;
    assert.throws(() => check(bad), refused, when);
  }

  const hidden = withValuePhase();
  for (const v of phaseNamed(hidden, "safety").values) {
    v.when = "NOT build-guarded";
  }
  assert.throws(
    () => check(hidden),
    /offers every value under a `when` - at least one must be offered in every run/
  );
});

// The build question asks the outcome only, in every run: whether the build is safe was the
// reviewer's decision in the build check. After a self-build it offers reproducing first,
// after an agent's build the linter could not confirm the override last.
test("the build question offers the three outcomes", () => {
  const built = fresh()
    .llmPhases()
    .phases.find((p) => p.name === "built");
  assert.deepEqual(
    valuesOf(built, { "self-build": true }).map((v) => v.label),
    [
      "Builds and reproduces",
      "The built add-on does not match the submitted XPI",
      "The build failed",
    ]
  );
  for (const fact of ["agent-built", "agent-build-failed"]) {
    assert.deepEqual(
      valuesOf(built, { [fact]: true }).map((v) => v.label),
      [
        "The built add-on does not match the submitted XPI",
        "The build failed",
        "The XPI was correctly reproduced [override]",
      ],
      fact
    );
  }
});

// A phase offers no answers of its own: a person is offered the manual review's answers.
// Only a process-value phase puts a question of its own, the one it hands over where no
// check routes a to-do to it, so `question` on any other phase is refused at load.
test("a phase authors no `choices`, and only a value phase a `question`", () => {
  for (const name of ["ask", "built"]) {
    const authored = fresh();
    phaseNamed(authored, name).choices = [
      { label: "Yes", verdict: "cleared", description: "y" },
    ];
    assert.throws(
      () => check(authored),
      saying("authors `choices`, which nothing reads"),
      name
    );
  }
  for (const name of ["ask", "verify", "spawn"]) {
    const authored = fresh();
    phaseNamed(authored, name).question = "Who builds?";
    assert.throws(
      () => check(authored),
      saying(
        "but authors `question` - only a `value` phase hands over a question"
      ),
      name
    );
  }
  const built = fresh();
  phaseNamed(built, "built").question = "Does it build?";
  check(built);
});

// What the Build Review Details say came of the agent's build is authored once per result
// of its attempt, and a result with no wording, or a wording for the reviewer's own build,
// is refused at load.
test("each result of the agent's attempt is worded", () => {
  assert.deepEqual(Object.keys(fresh().llmPhases().buildResults).sort(), [
    "agent-build-failed",
    "agent-built",
    "build-unsafe",
    "rescue-failed",
    "rescue-mismatch",
    "vulnerable-build-skipped",
  ]);
  const missing = fresh();
  delete missing.doc["llm-phases"]["build-results"]["build-unsafe"];
  assert.throws(() => check(missing), saying("build-unsafe"));
  const extra = fresh();
  extra.doc["llm-phases"]["build-results"]["self-build"] = "not built";
  assert.throws(() => check(extra), saying("self-build"));
});

// A process value is declared by the phase that asks for it, and every name a condition
// reads from it is checked at load: a typo in either name is refused rather than read as a
// step that never prints.
test("a process-value phase declares its values, and conditions read only those", () => {
  check(withValuePhase());
  const loaded = withValuePhase()
    .llmPhases()
    .phases.find((p) => p.name === "safety");
  assert.deepEqual(
    loaded.values.map((v) => [v.value, v.label, v.reports]),
    [
      ["safe", "Safe", null],
      ["unsafe", "Unsafe", "build-reproduces-xpi"],
    ]
  );

  const none = withValuePhase();
  delete phaseNamed(none, "safety").values;
  assert.throws(
    () => check(none),
    /answers with `value` but offers no `values`/
  );
  const stray = fresh();
  phaseNamed(stray, "ask").values = phaseNamed(stray, "built").values;
  assert.throws(
    () => check(stray),
    /answers with `words` but authors `values` - only a `value` phase/
  );
  const twice = withValuePhase();
  phaseNamed(twice, "safety").values[1].value = "safe";
  assert.throws(() => check(twice), /offers the value `safe` twice/);
  const label = withValuePhase();
  phaseNamed(label, "safety").values[1].label = "Safe";
  assert.throws(() => check(label), /offers the label `Safe` twice/);
  const upper = withValuePhase();
  phaseNamed(upper, "safety").values[0].value = "Safe";
  assert.throws(() => check(upper), /value `Safe` is not a lower-case name/);
  const notAborting = withValuePhase();
  phaseNamed(notAborting, "safety").values[1].reports = "unused-files";
  assert.throws(
    () => check(notAborting),
    /reports `unused-files`, which is not an error check with an early-exit or late-exit/
  );

  // A check that reads no single artifact: the finding names no file, so nothing could say
  // which artifact it is about.
  const everywhere = withValuePhase();
  Object.values(everywhere.doc)
    .filter(Array.isArray)
    .flat()
    .find((e) => e?.check === "build-reproduces-xpi").input = "all";
  assert.throws(
    () => check(everywhere),
    (err) =>
      err.message.includes(
        "reports `build-reproduces-xpi`, whose `input: all` reads no single artifact"
      )
  );

  // A check that aborts the review but stamps no error of its own (`severity: auto`): its
  // finding could not abort, so the value would end nothing.
  const weak = withValuePhase();
  phaseNamed(weak, "safety").values[1].reports = "vendor-vulnerable";
  assert.throws(
    () => check(weak),
    /reports `vendor-vulnerable`, which is not an error check/
  );

  for (const [when, refusal] of [
    ["value(safety, safe)", null],
    [
      "value(safty, safe)",
      /no phase of this prompt returns a process value called `safty`/,
    ],
    [
      "value(safety, maybe)",
      /`safety` never returns \(expected one of: safe, unsafe\)/,
    ],
    [
      "value(ask, safe)",
      /no phase of this prompt returns a process value called `ask`/,
    ],
  ]) {
    const registry = withValuePhase();
    phaseNamed(registry, "close").steps[0].when = when;
    if (refusal) {
      assert.throws(() => check(registry), refusal, when);
    } else {
      check(registry);
    }
  }
});

// ---- the early exit's registry half ----

// The review ends with ONE closing phase, the last, and it hands over what the reviewer is
// left with. A second would never be reached, one that is not last would end the review with
// phases still to come, and one missing a slot would drop that part from every review.
test("the closing phase is the one last phase, and carries both hand-over slots", () => {
  for (const slot of ["{{details}}", "{{tally}}"]) {
    const registry = fresh();
    // The step that hands the review over: the last but the closing link to ATN.
    const body = phaseNamed(registry, "close").steps.at(-2);
    assert.ok(body.text.includes(slot), `close carries ${slot} as shipped`);
    body.text = body.text.replace(slot, "somewhere");
    assert.throws(
      () => check(registry),
      new RegExp(`phase \`close\` carries no ${slot.replace(/[{}]/g, "\\$&")}`),
      `close without ${slot}`
    );
  }

  const none = fresh();
  phaseNamed(none, "close").answer = "hints";
  assert.throws(() => check(none), /needs exactly one phase answering `end`/);

  const notLast = fresh();
  const phases = notLast.doc["llm-phases"].phases;
  phases.splice(phases.length - 2, 0, phases.pop());
  assert.throws(() => check(notLast), /and it must be the last/);
});

// At most one of the two openings prints - the settled one, or the aborted one - and each
// later part only where it applies: the wait where an agent was started, "LLM decisions"
// where the agent judged anything. The summary and the details always.
test("the closing phase says only what applies to the review it closes", () => {
  const close = fresh()
    .llmPhases()
    .phases.find((p) => p.name === "close");
  const heads = (run) =>
    stepsOf(close, run).map((x) => x.text.split(/[.:]/)[0]);
  const full = { spawned: true, decided: true };
  assert.deepEqual(heads({ halted: false, ...full }), [
    "The review is settled",
    "Wait for every agent you spawned to come back",
    "Give the reviewer what follows, each part under a heading of its own and in this order",
    'Under "LLM decisions", write your own account in two sections',
    'Under "Summary", this, as it is written here',
  ]);
  assert.match(
    stepsOf(close, { halted: true, ...full })[0].text,
    /^The review was aborted before it finished/
  );
  // A review whose first prompt is already the closing one: nothing ran before it.
  assert.deepEqual(heads({ halted: false, first: true }), [
    "Give the reviewer what follows, each part under a heading of its own and in this order",
    'Under "Summary", this, as it is written here',
  ]);
  // An abort is news even then.
  assert.match(
    stepsOf(close, { halted: true, first: true })[0].text,
    /^The review was aborted/
  );
});

// A step prints when its `when:` condition holds over the facts this run meets: the flags
// it was given, `aborted` once a finding aborted the review, and each fact the run record
// answers true. A step with no condition prints in every run.
test("a step prints when its condition holds over the run's facts", () => {
  const step = (when, text) => ({
    when: when === null ? null : parseCondition(when),
    text,
  });
  const phase = {
    steps: [
      step(null, "always"),
      step("NOT aborted", "running"),
      step("aborted", "aborted"),
      step("NOT aborted AND NOT llm-skip-summary", "asking"),
      step("sca AND NOT aborted", "building"),
      step("NOT aborted AND (sca OR NOT llm-skip-summary)", "either"),
    ],
  };
  const texts = (run) => stepsOf(phase, run).map((s) => s.text);
  assert.deepEqual(texts({ skip: [], halted: false, sca: false }), [
    "always",
    "running",
    "asking",
    "either",
  ]);
  assert.deepEqual(texts({ skip: [], halted: true, sca: true }), [
    "always",
    "aborted",
  ]);
  // --llm-skip-summary withholds a step that needs it off ...
  assert.deepEqual(
    texts({ skip: ["llm-skip-summary"], halted: false, sca: false }),
    ["always", "running"]
  );
  // ... while a step with an OR still prints where its other arm holds.
  assert.deepEqual(
    texts({ skip: ["llm-skip-summary"], halted: false, sca: true }),
    ["always", "running", "building", "either"]
  );
});

// The shipped conditions, loaded parsed: what each phase's steps read.
test("the shipped steps carry the conditions they are printed under", () => {
  const loaded = fresh().llmPhases().phases;
  const when = (name) =>
    loaded
      .find((p) => p.name === name)
      .steps.map((x) => (x.when ? namesOf(x.when).sort() : null));
  // A review the deterministic checks aborted starts no agent and verifies or settles
  // nothing: every step of the three phases before the questions carries `aborted`.
  assert.deepEqual(when("spawn"), [
    ["aborted", "llm-skip-summary"],
    ["aborted", "sweep-xpi"],
    ["aborted", "sweep-sca"],
    ["aborted", "sweep-sca", "sweep-xpi"],
  ]);
  assert.deepEqual(when("verify"), [["aborted"]]);
  assert.deepEqual(when("settle"), [["aborted"]]);
  // The build opening: only a source review that a build can be made from (`unbuildable`).
  // The Build Review Details show wherever the build was vouched for, and the build
  // question's first step is worded by the build result.
  const calls = (name) =>
    loaded
      .find((p) => p.name === name)
      .steps.map((x) => (x.when ? callsOf(x.when).map((c) => c.args) : null));
  assert.deepEqual(when("built"), [
    ["aborted", "build-guarded", "sca", "unbuildable"],
    ["aborted", "agent-built", "unbuildable"],
    ["aborted", "agent-build-failed", "unbuildable"],
    ["aborted", "self-build", "unbuildable"],
    ["aborted", "unbuildable"],
  ]);
  // The wait step carries its phase's own condition beside `spawned`.
  assert.deepEqual(when("ask"), [
    ["aborted", "spawned"],
    ["aborted"],
    ["aborted"],
  ]);
  // The restart prompt is no phase: "close the review" offers it where the review can be
  // restarted as an XPI review, so its steps carry no condition.
  assert.deepEqual(
    fresh()
      .llmPhases()
      .restart.steps.map((x) => x.when ?? null),
    [null, null]
  );
  // After `keep`, the close shows nothing `downgrade` already showed.
  // Where the add-on's review page on ATN is known, the close ends on a link to it.
  assert.deepEqual(when("close"), [
    ["aborted"],
    ["aborted", "first"],
    ["spawned"],
    ["decided", "review-url"],
    ["decided", "review-url"],
    ["decided"],
    [],
    ["review-url"],
  ]);
  assert.deepEqual(calls("close"), [
    [],
    [],
    [],
    [["downgrade", "keep"]],
    [["downgrade", "keep"]],
    [],
    [["downgrade", "keep"]],
    [],
  ]);
  // The preamble: the first prompt only, and never above a first-pass close. Its writing rule
  // only where no build check's intro said it already.
  assert.deepEqual(
    fresh()
      .llmPhases()
      .preamble.map((x) => namesOf(x.when).sort()),
    [
      ["closing", "first"],
      ["build-checked", "closing", "first"],
    ]
  );
});

// A check asked in a phase of its own names one a PERSON answers, with their words or one of
// its values, and is itself a question only a person answers: a phase that does not exist
// would route its case where nothing opens it, one an agent answers with a verdict would
// hand a reviewer's question to a model, and a case an agent screens would be neither
// listed as a question nor dropped as one on an abort.
test("asked-in names a phase a person answers, on a question only a person answers", () => {
  // The raw entry in the document: allEntries hands out copies.
  const entry = (r) =>
    r.doc["deterministic-phase"].find(
      (e) => e.check === "build-reproduces-xpi"
    );
  assertAskedIn(fresh(), "t.yaml");
  for (const answer of ["value", "words"]) {
    const asked = fresh();
    phaseNamed(asked, "built").answer = answer;
    assertAskedIn(asked, "t.yaml");
  }

  for (const [phase, refusal] of [
    ["builds", /is asked in `builds`, which is not a phase a person answers/],
    ["settle", /is asked in `settle`, which is not a phase a person answers/],
  ]) {
    const wrong = fresh();
    entry(wrong)["asked-in"] = phase;
    assert.throws(() => assertAskedIn(wrong, "t.yaml"), refusal, phase);
  }

  const screened = fresh();
  entry(screened)["instructions-for-llm"] = "read the build log";
  assert.throws(
    () => assertAskedIn(screened, "t.yaml"),
    /is not a question only a person answers/
  );
});

// A case sent on from settle goes to a phase between settle and ask: one before settle is
// passed over once the case reaches it, one after ask leaves what the agent cannot tell nowhere
// to go. The agent judges in it (a verdict phase accepting `ask`, so what it cannot tell still
// reaches a person), and then the check authors the instruction the case is judged by there,
// or a person answers it, and then the case is put in its wording for a person and authors no
// instruction for an agent. Its check offers `ask` in settle.
test("sent-on-to names a phase between settle and ask, the agent judges in or a person answers", () => {
  const entryOf = (id) => (r) =>
    r.doc["deterministic-phase"].find((e) => e.check === id);
  const entry = entryOf("privacy-policy");
  const unread = entryOf("unreviewed-source");
  // No authored check sends a case on to a phase the agent judges in today, so one is made
  // here: a verdict phase before `ask`, which privacy-policy sends its `ask` on to.
  const fresh = () => {
    const r = loadRegistry();
    const phases = r.doc["llm-phases"].phases;
    phases.splice(
      phases.findIndex((p) => p.name === "ask"),
      0,
      {
        name: "judged",
        answer: "verdict",
        verbs: ["reported", "cleared", "ask"],
        "verb-prose": {
          reported: { says: "It is reported." },
          cleared: { says: "It is cleared." },
          ask: { says: "It cannot be told." },
        },
        intro: "",
        steps: [{ when: "NOT aborted", text: "Judge every entry." }],
      }
    );
    Object.assign(entry(r), {
      "sent-on-to": "judged",
      "sent-on-instruction": "Judge it against the policy.",
    });
    return r;
  };
  assertSentOnTo(fresh(), "t.yaml");

  const notBetween =
    /is sent on to `[\w-]+`, which is not a phase between `settle` and `ask` that the agent judges in, accepting `ask`, or that a person answers/;
  for (const [mutate, refusal] of [
    [(r) => (entry(r)["sent-on-to"] = "nowhere"), /is sent on to `nowhere`/],
    [(r) => (entry(r)["sent-on-to"] = "verify"), notBetween],
    [(r) => (entry(r)["sent-on-to"] = "ask"), notBetween],
    [(r) => (unread(r)["sent-on-to"] = "ask"), notBetween],
    [
      (r) => (phaseNamed(r, "judged").verbs = ["reported", "cleared"]),
      notBetween,
    ],
    [
      (r) => (entry(r)["settle-verbs"] = ["cleared"]),
      /offers no `ask` in `settle`, so no case of it is ever sent on/,
    ],
    [
      (r) => delete entry(r)["sent-on-instruction"],
      /where the agent judges it, but authors no `sent-on-instruction`/,
    ],
    [
      (r) => delete entry(r)["sent-on-to"],
      /authors `sent-on-instruction` without `sent-on-to`/,
    ],
    [
      (r) => (unread(r)["sent-on-instruction"] = "judge it"),
      /which a person answers in the check's wording for a person - its `sent-on-instruction` would be read by nobody/,
    ],
  ]) {
    const wrong = fresh();
    mutate(wrong);
    assert.throws(() => assertSentOnTo(wrong, "t.yaml"), refusal);
  }
});

// An `ask-hint` asks the agent's `ask` for a hint: the check must offer `ask` in settle, or no
// hint is ever written, and its instructions must say what the hint holds.
test("ask-hint needs an ask in settle and instructions that say what the hint holds", () => {
  const unread = (r) =>
    r.doc["deterministic-phase"].find((e) => e.check === "unreviewed-source");
  assertAskHint(fresh(), "t.yaml");
  for (const [mutate, refusal] of [
    [
      (r) => (unread(r)["settle-verbs"] = ["cleared"]),
      /sets `ask-hint` but offers no `ask` in `settle`/,
    ],
    [
      (r) => (unread(r)["instructions-for-llm"] = "Judge the file."),
      /sets `ask-hint` but its `instructions-for-llm` do not say what "askHint" holds/,
    ],
  ]) {
    const wrong = fresh();
    mutate(wrong);
    assert.throws(() => assertAskHint(wrong, "t.yaml"), refusal);
  }
});

// `needs-other-file-finding` drops a finding that stands alone in its file, so it is allowed
// only on a fixed band: a band decided at run time, or none, would make the drop depend on
// more than the file. The schema holds it to a gate: true, or left out.
test("needs-other-file-finding is a gate on a fixed band", () => {
  const notice = (r) =>
    r.doc["deterministic-phase"].find((e) => e.check === "untrusted-library");
  assertNeedsOtherFileFinding(fresh(), "t.yaml");
  for (const band of ["auto", "hold-or-error", "none"]) {
    const wrong = fresh();
    notice(wrong).severity = band;
    assert.throws(
      () => assertNeedsOtherFileFinding(wrong, "t.yaml"),
      /sets `needs-other-file-finding` on severity .* which is not a fixed band/
    );
  }
  for (const value of [false, "yes"]) {
    const wrong = fresh();
    notice(wrong)["needs-other-file-finding"] = value;
    assert.throws(
      () => assertEntries(wrong, "t.yaml"),
      /needs-other-file-finding/
    );
  }
});

// The preamble's parts are conditioned and printed like steps, so they are checked like
// them - a stray key, a condition naming an unknown fact, and a self-numbered part are all
// refused.
test("the preamble's parts are checked like steps", () => {
  for (const [mutate, refusal] of [
    [
      (part) => (part.skip = "first"),
      // Named as a part of the preamble, not as a step of some other list.
      /llm-phases \(t\.yaml\) `preamble` part 1 authors `skip`, which this prompt cannot act on/,
    ],
    [
      (part) => (part.when = "first AND nonsense"),
      /is conditioned on `nonsense`/,
    ],
    [
      (part) => (part.text = "1. This review runs in passes."),
      /numbers itself/,
    ],
  ]) {
    const registry = fresh();
    mutate(registry.doc["llm-phases"].preamble[0]);
    assert.throws(() => check(registry), refusal);
  }
});
