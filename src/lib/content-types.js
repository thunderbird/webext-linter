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

/**
 * Each file of the artifact with the MIME type its magic bytes name. A file they name nothing
 * for - every text file among them - is left out, so a lookup answers undefined for it.
 * @param {{files: Iterable<[string, Buffer]>}} artifact  Its files: every file of an XPI, the
 *   source view of an archive.
 * @returns {Promise<Map<string, string>>}
 */
export async function contentTypesOf(artifact) {
  const types = new Map();
  for (const [file, buf] of artifact.files) {
    const found = await fileTypeFromBuffer(buf);
    if (found) {
      types.set(file, found.mime);
    }
  }
  return types;
}
