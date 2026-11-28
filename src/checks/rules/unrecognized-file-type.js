// A packaged file the add-on LOADS (declared in the manifest.json, or via a <script src>) that
// is of no kind the review reads or knows to be no code (src/util/files.js fileKind, and a
// <script src> target needs a JavaScript suffix) - the browser executes/uses it, but no check
// could classify it, so it went unreviewed. The backstop that makes the JS suffix list safe: an
// un-enumerated suffix stops being a silent gap and becomes a loud finding.
//
// Belongs here: turning reachability's precomputed unrecognizedRefs into findings. Does NOT
// belong here: detecting the refs (that is the manifest.json / <script> walk in
// src/lib/reachability.js), what a file is (src/util/files.js fileKind, and the content types
// it reads, src/lib/content-types.js), authored wording (assets/registry.yaml), and severity
// (that entry).

import { finding } from "../../report/finding.js";
import { buildReachability } from "../../lib/reachability.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: import("../../report/finding.js").Finding[]}}
   */
  async run(ctx) {
    const findings = [];
    for (const ref of (await buildReachability(ctx)).unrecognizedRefs) {
      findings.push(
        finding({
          ...ctx.artifact.at(ref.file),
          data: {
            referrer:
              ref.line != null ? `${ref.referrer}:${ref.line}` : ref.referrer,
          },
        })
      );
    }
    return { findings };
  },
};
