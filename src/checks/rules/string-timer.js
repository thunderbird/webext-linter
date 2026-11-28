// A code string passed to setTimeout/setInterval in authored JavaScript - the
// string is eval'd, so it is dynamic code execution, not allowed.
//
// It reads the review target (`input: source`): the XPI in an XPI review, the archive in a
// source review. There the XPI is build output - bundled, minified, transformed - whose files
// cannot be tied back to the source, so its libraries cannot be told from the developer's own
// code. The source is where the developer's code is read.
//
// Belongs here: a finding per code-string-timer hit. Does NOT belong here: the
// scan (-> getEvalScan in src/lib/eval-scan.js, shared with the other
// dynamic-execution checks), authored wording (-> assets/registry.yaml), and
// severity (-> that registry entry).

import { VERDICT } from "../../lib/enum.js";
import { finding } from "../../report/finding.js";
import { dedupe } from "../../lib/util.js";
import { getEvalScan } from "../../lib/eval-scan.js";

export default {
  async run(ctx) {
    const out = [];
    for (const hit of (await getEvalScan(ctx)).hits) {
      if (hit.type !== "string-timer") {
        continue;
      }
      const loc = { line: hit.line, column: hit.column };
      out.push(finding({ ...ctx.artifact.at(hit.file, loc) }));
      ctx.note?.(
        ctx.artifact.at(hit.file, loc),
        "setTimeout/setInterval(string)",
        VERDICT.FAIL
      );
    }
    return { findings: dedupe(out) };
  },
};
