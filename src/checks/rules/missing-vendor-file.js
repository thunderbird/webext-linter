// Flags a VENDOR entry that names a file not present in the submission - a stale
// entry or a forgotten file. Contrast the package.json side, where a declared
// dependency whose file is absent is intentionally ignored (dependencies are
// installed/bundled at build time and the submission may predate the build - see
// verifyPackage in src/vendor/verify.js). resolveVendor recorded these on the
// vendor reading's `missing`, and this check only reads them. Deterministic, no
// network.
//
// Belongs here: turning each missing VENDOR entry into a finding and a note.
// Does NOT belong here: the VENDOR parse (-> src/normalize/vendor.js) and the
// store resolution (-> src/vendor/resolve.js) or the wording (-> the registry).

import { VERDICT } from "../../lib/enum.js";
import { finding } from "../../report/finding.js";
import { readVendorFile } from "../../normalize/vendor.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: import("../../report/finding.js").Finding[]}}
   */
  async run(ctx) {
    const { artifact } = ctx;
    const missing = (await ctx.vendor()).missing ?? [];
    if (!missing.length) {
      return { findings: [] };
    }
    // The missing path is the location (listed under the entry), and the VENDOR file
    // name fills the message's {{item}}. The source URL rides on the feed note.
    const vendorName = readVendorFile(artifact)?.name ?? "VENDOR";
    const findings = [];
    for (const { path, sourceUrl } of missing) {
      ctx.note?.(
        ctx.artifact.at(vendorName),
        `${path} declared (source ${sourceUrl}) but not in the submission`,
        VERDICT.FAIL
      );
      findings.push(finding({ ...ctx.artifact.at(path), item: vendorName }));
    }
    return { findings };
  },
};
