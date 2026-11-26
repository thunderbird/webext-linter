// The content type of each file of an artifact: the MIME type its magic bytes name, read with
// the npm package file-type. It tells media - an image, a video, a sound, a font - by what
// the file IS rather than by what it is called, so a .png that is no image is not taken for
// one, and no list of media extensions is kept (src/util/files.js fileKind reads the type).
// Text has no magic bytes, so a text file has no content type.
//
// Computed once per artifact, on first ask, behind ctx.contentTypes() (src/review/products.js):
// file-type is async, and the artifact load is not.
//
// Belongs here: reading the content types. Does NOT belong here: what a type means for a check
// (-> src/util/files.js fileKind, and the checks that ask it).

import { fileTypeFromBuffer } from "file-type";
import { withExperiment } from "../addon/store.js";

/**
 * Each file of the artifact with the MIME type its magic bytes name. A file they name nothing
 * for - every text file among them - is left out, so a lookup answers undefined for it.
 * @param {object} artifact  Every file of an XPI, or of an archive: its source view and its
 *   Experiment folder (withExperiment), so a binary there has its type too.
 * @returns {Promise<Map<string, string>>}
 */
export async function contentTypesOf(artifact) {
  const types = new Map();
  for (const [file, buf] of withExperiment(artifact)) {
    const found = await fileTypeFromBuffer(buf);
    if (found) {
      types.set(file, found.mime);
    }
  }
  return types;
}
