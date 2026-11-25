// The manifest.json policy for extension pages lets a script or worker come from a local
// scheme - blob: or filesystem: - so code built from a string the add-on holds can run,
// as with eval. Mozilla's add-on policies allow none of them in an extension's CSP (MDN,
// manifest.json content_security_policy), and Manifest V3 already refuses them. Without one,
// a worker or script built from a string cannot run, so no code scan is needed. A sandbox
// policy is not read: a sandboxed page runs without the extension's privileges
// (src/scan/csp.js).
//
// Belongs here: emitting one finding per scheme the policy allows. Does NOT belong here: CSP
// parsing (-> src/scan/csp.js via getEvalScan in src/lib/eval-scan.js), authored wording (->
// assets/registry.yaml), and severity (-> that registry entry).

import { VERDICT } from "../../lib/enum.js";
import { finding } from "../../report/finding.js";
import { getEvalScan } from "../../lib/eval-scan.js";

export default {
  async run(ctx) {
    const findings = [];
    for (const scheme of (await getEvalScan(ctx)).localScriptSchemes) {
      ctx.note?.(ctx.manifest.locus(), `CSP ${scheme}`, VERDICT.FAIL);
      findings.push(
        finding({
          ...ctx.manifest.locus("content_security_policy"),
          item: scheme,
        })
      );
    }
    return { findings };
  },
};
