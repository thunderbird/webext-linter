// Flags a vendored library that could not be checked for known vulnerabilities.
// The vendor audit behind ctx.vendor() (src/vendor/verify.js auditGithub) tried to prove
// an npm identity for every github-sourced VENDOR entry, by content-hash matching
// the bundled bytes against the repo-name candidate, and audited the ones it could. The entries
// it could NOT resolve are recorded on the vendor reading's `unaudited`, and this check just
// reads that and surfaces one info per entry, so the reviewer knows the library
// went unaudited and the developer is nudged toward an npm-hosted source.
// Deterministic, no network: a pure reader of the shared store.
//
// (First-party trusted-org github sources are never recorded as unaudited - they
// are accepted by provenance - so they produce nothing here. npm-sourced entries
// and resolved github twins are audited by vendor-vulnerable instead.)
//
// Belongs here: turning each the vendor reading's `unaudited` entry into an info finding +
// note. Does NOT belong here: the resolution/audit attempt (-> src/vendor/
// verify.js), or the wording (-> the registry).

import { VERDICT } from "../../lib/enum.js";
import { finding } from "../../report/finding.js";
import { lineContaining } from "../../lib/util.js";
import { fileIn } from "../../addon/store.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  /**
   * @param {RunContext} ctx
   * @returns {{findings: import("../../report/finding.js").Finding[]}}
   */
  async run(ctx) {
    const { artifact } = ctx;
    const vendor = await ctx.vendor();
    const unaudited = vendor?.unaudited ?? [];
    const vendorName = vendor?.vendorFile ?? null;
    const vendorText = vendorName
      ? (fileIn(artifact, vendorName)?.toString("utf8") ?? "")
      : "";
    const findings = [];
    for (const { path, source } of unaudited) {
      const line = source ? lineContaining(vendorText, source) : null;
      const loc = line ? { line } : undefined;
      ctx.note?.(
        ctx.artifact.at(vendorName, loc),
        `${path} (source ${source}) could not be checked for known vulnerabilities`,
        VERDICT.SKIPPED
      );
      findings.push(
        finding({
          ...ctx.artifact.at(vendorName, loc), // The generic message has no {{item}} slot, so `item` surfaces on the
          // location line: show the unauditable CDN source URL (the actionable
          // thing), not the local vendored path.
          item: source,
        })
      );
    }
    return { findings };
  },
};
