// The fork question for each add-on on ATN whose name the submission uses: the candidates it
// could be a fork of. They were found once, where the normal checks start
// (src/lib/fork-candidates.js, read as ctx.forkCandidates), so this only raises one case per
// candidate, naming it as the case's item "<name> (slug: <slug>)": two add-ons on ATN can
// share a name, never a slug. A candidate whose name is the same as one of the
// submission's names carries the hint "same name": two add-ons must not share a name, so the
// agent asks the reviewer about it whatever the name says. Any other candidate the agent
// clears where the shared words are a technical term or a product both add-ons work with, and
// asks about otherwise: a name match is never a verdict. Runs in every review. Where there are
// no candidates, or no catalog to match against, it raises nothing. The manual-checks entry
// forked-add-on asks the plain question in every review, since a renamed fork matches no name.
//
// Belongs here: raising one case per candidate, and marking the same name. Does NOT belong
// here: the catalog (-> src/lib/ext-catalog.js), the matching (-> src/lib/fork-candidates.js),
// the wording (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { sameName, submittedNames } from "../../lib/fork-candidates.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

export default {
  /**
   * @param {RunContext} ctx  The shipped XPI's context (`input: xpi`).
   * @returns {{findings: [], escalations: Escalation[]}}
   */
  run(ctx) {
    const candidates = ctx.forkCandidates ?? [];
    if (candidates.length === 0) {
      return { findings: [], escalations: [] };
    }
    const names = submittedNames(ctx);
    return {
      findings: [],
      escalations: candidates.map(({ name, slug }) => {
        const same = names.some((own) => sameName(own, name));
        // The slug names the add-on: two on ATN can share a name, never a slug.
        const item = `${name} (slug: ${slug})`;
        ctx.note?.(
          ctx.manifest.locus(),
          same ? `name is "${item}"` : `name matches "${item}"`,
          VERDICT.UNSURE
        );
        // A whole-add-on question: it names the reviewed artifact, so its entry carries that
        // artifact's root, and the candidate rides the case as its item.
        return {
          ...ctx.artifact.at(),
          item,
          ...(same ? { hint: "same name" } : {}),
        };
      }),
    };
  },
};
