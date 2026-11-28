// Puts to the agent each place the code runs a WebAssembly module that is no module file of
// the artifact, one case per place: bytes written into the code, or bytes the scan cannot
// place, such as bytes made at run time. A module file the place names by its file name is
// wasm-module's, and a place handed a module compiled elsewhere (`new WebAssembly.Instance`)
// is judged where its bytes were compiled.
//
// Such a module has no trusted ground, so it is a black box, judged by the black-box rules
// (assets/registry.yaml). The black box never looks at the bytes, so it holds whatever made
// them. In a source review, a place whose literal names a module file the archive does not
// hold is no case: the release build makes that module, from source the review reads. A place
// in a trusted library's own code is no case: the library is trusted, its modules with it, as
// a recognised JavaScript library is. Bytes fetched from a remote server are remote code, a
// question for remote-resources, not this one: a literal remote URL raises no case here, and
// bytes the scan cannot place are a remote-resources case as well, which settles where they
// come from.
//
// Where the scan cannot place the bytes, the agent first decides whether they are one of the
// artifact's module files, and clears the case if so: wasm-module judges that file. It clears
// it too where they come from a remote server, which remote-resources rejects.
//
// Belongs here: which places are cases, and what each says. Does NOT belong here: finding the
// places (-> src/parse/wasm-sites.js), gathering the modules and matching them (->
// src/lib/wasm-places.js), the wording (-> assets/registry.yaml).

import { VERDICT } from "../../lib/enum.js";
import { trunc } from "../../lib/util.js";
import { ARTIFACT_SCA } from "../../lib/artifacts.js";
import { getWasmPlaces } from "../../lib/wasm-places.js";

/** @typedef {import("../registry.js").RunContext} RunContext */
/** @typedef {import("../escalation.js").Escalation} Escalation */

/**
 * Where a place's bytes come from, as its case says it.
 * @param {object} place  A place of src/lib/wasm-places.js.
 * @param {{file: string, trusted: ?string}[]} modules
 * @param {boolean} sca  A source review.
 * @returns {string}
 */
function bytesHint({ bytes }, modules, sca) {
  if (bytes?.kind === "code") {
    return "bytes written into the code";
  }
  if (bytes?.kind === "name") {
    return `names ${bytes.name}, which the add-on does not hold`;
  }
  const files = modules.length
    ? `the module files: ${modules.map((m) => m.file).join(", ")}`
    : sca
      ? "the source archive holds no module file, but the release build may make one"
      : "the add-on holds no module file";
  return `bytes the scan cannot place (${files})`;
}

export default {
  /**
   * @param {RunContext} ctx  The ctx over the artifact under review.
   * @returns {Promise<{findings: [], escalations: Escalation[]}>}
   */
  async run(ctx) {
    const { modules, places } = await getWasmPlaces(ctx);
    const sca = ctx.artifact.kind === ARTIFACT_SCA;
    const escalations = [];
    for (const place of places) {
      if (
        place.bytes?.kind === "module" ||
        // Remote code, which remote-resources reports.
        place.bytes?.kind === "remote" ||
        place.modules.length > 0 ||
        !place.authored ||
        // A file the source archive does not hold: the release build makes it.
        (sca && place.bytes?.kind === "name")
      ) {
        continue;
      }
      const at = ctx.artifact.at(place.file, {
        line: place.line,
        column: place.column,
      });
      ctx.note?.(at, place.api, VERDICT.UNSURE);
      escalations.push({
        ...at,
        item: place.api,
        hint:
          `${bytesHint(place, modules, sca)}. Imports: ` +
          // A call that only compiles takes no import object: saying "none" would read as a
          // module handed nothing, where it is handed its imports later. Otherwise the import
          // object as written, the add-on's own text, cut for display.
          (place.compiles
            ? "given where the module is instantiated"
            : place.imports
              ? trunc(place.imports)
              : "none"),
      });
    }
    return { findings: [], escalations };
  },
};
