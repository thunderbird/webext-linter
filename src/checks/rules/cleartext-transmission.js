// Deterministic check: data transmitted to a remote host over an unencrypted
// connection (an http://, ws:// or ftp:// URL - the non-TLS schemes). Any data
// sent in cleartext can be read or tampered with in transit, so it is an error
// regardless of what is sent (no payload gate).
//
// Scoped to overt transmission APIs (fetch and friends). A URL channel (a resource
// load, a stylesheet, a window, a navigation) that carries data out is the
// data-exfiltration check's, so it is not reported here too.
//
// It reads the review target (`input: source`): the XPI in an XPI review, the archive in a
// source review. There the XPI is build output - bundled, minified, transformed - whose files
// cannot be tied back to the source, so its libraries cannot be told from the developer's own
// code; the source is where the developer's code is read.
//
// Belongs here: turning each overt cleartext remote sink into a finding. Does
// NOT belong here: the sink scan (-> src/parse/network-sinks.js, aggregated once
// by src/lib/outbound-sinks.js), and authored wording (-> the response in
// assets/registry.yaml), severity (-> that registry entry).

import { VERDICT } from "../../lib/enum.js";
import { getOutboundSinks, sinkLabel } from "../../lib/outbound-sinks.js";
import { finding } from "../../report/finding.js";

/** @typedef {import("../registry.js").RunContext} RunContext */

export default {
  async run(ctx) {
    const out = [];
    for (const sink of await getOutboundSinks(ctx)) {
      if (!sink.channel.overt || !sink.destClass.remote) {
        continue;
      }
      if (!sink.cleartext) {
        continue; // an encrypted (https/wss/ftps) remote transmission is fine
      }
      const loc = { line: sink.line, column: sink.column };
      // The destination as written rides on `hint`, so every cleartext send shares
      // one item-free message and they collapse into a single entry with a locus per
      // site. Naming the host in the message instead would split them one per host,
      // and the host is the lesser fact: `sink.host` is null whenever the URL is
      // assembled at run time (`http://${server}/api`), while the line the developer
      // wrote is always showable.
      const label = sinkLabel(sink, "cleartext send");
      out.push(finding({ ...ctx.artifact.at(sink.file, loc), hint: label }));
      ctx.note?.(ctx.artifact.at(sink.file, loc), label, VERDICT.FAIL);
    }
    return { findings: out };
  },
};
