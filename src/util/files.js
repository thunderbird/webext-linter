// File-classification primitives shared across the whole tool: which add-on
// paths count as JavaScript or HTML, and the small path helpers built on them.
// One neutral home (importable from every layer) so the extension sets cannot
// drift between the source collector, the normalizer, and the checks.
//
// Belongs here: pure path/extension string helpers (extname, basename, dirname, globMatch),
// the extension sets built on them, and fileKind, which reads them. The sets, by who reads
// them: code the checks parse (JS / CSS / HTML / SFC, their union CODE), source only the agent
// reads (AGENT_READ), archives (ARCHIVE), and text that is no code (TEXT_DATA, and the
// NO_CODE_FILE_NAMES, the VENDOR_FILE_NAMES among them). No filesystem IO and no
// dependencies: a file's content type is read elsewhere (src/lib/content-types.js) and handed
// in. Does NOT belong here: reading files off disk or out of an archive - that is
// src/addon/load.js for the add-on and src/schema/load.js for schemas.

/** Extensions treated as JavaScript source: the ESM/CJS variants (Gecko loads a
 *  background.scripts entry by PATH, so a .cjs script is executable code and must be
 *  parsed and content-scanned like any .js), plus the TypeScript and JSX authored source
 *  a source code archive ships (the parser strips types, see src/parse/ast.js). This set is
 *  the source filter (collectJsSources), so a suffix missing here means the file is never
 *  parsed by ANY check - be inclusive: an over-inclusive guess costs one parse, an
 *  under-inclusive one silently skips review. A compiled XPI contains few of these. */
export const JS_EXTENSIONS = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".jsm",
  ".es",
  ".es6",
  ".ts",
  ".cts",
  ".mts",
  ".tsx",
  ".jsx",
]);

/** Extensions treated as CSS stylesheets. */
export const CSS_EXTENSIONS = new Set([".css"]);

/** Extensions treated as HTML documents. */
export const HTML_EXTENSIONS = new Set([".html", ".htm", ".xhtml"]);

/** Single-file-component extensions - one file carrying template + script + style,
 *  split by its own parser (src/scan/vue-sfc.js extractVueSfc). Named rather than
 *  spelled inline so the suffix lives in exactly one place, like every other type. */
export const SFC_EXTENSIONS = new Set([".vue"]);

/** The file types whose CONTENT this tool reviews: everything a scanner reads, parses,
 *  or extracts sources from. The union is the DEFINITION - consumers spread from it
 *  rather than restating which suffixes count, so a new parser is added to one set and
 *  every consumer follows. Used to decide whether a file has reviewable content at all
 *  (src/lib/bundled.js applyUnverifiedVendor) and by fileKind.
 *  Broader than the JS/CSS pair classifyFiles tests, which answers the narrower
 *  minified/obfuscated question. */
export const CODE_EXTENSIONS = new Set([
  ...JS_EXTENSIONS,
  ...CSS_EXTENSIONS,
  ...HTML_EXTENSIONS,
  ...SFC_EXTENSIONS,
]);

/** Binary archive extensions. A committed archive in a source submission is build
 *  output / a decoy, never authored source. The committed-build-artifact check rejects
 *  one anywhere in --sca-extracted, and unused-files flags one shipped in the XPI. */
export const ARCHIVE_EXTENSIONS = new Set([
  ".zip",
  ".xpi",
  ".crx",
  ".7z",
  ".rar",
  ".tar",
  ".tgz",
  ".gz",
]);

/** Source no check parses, which the agent alone reads, in the sweeps (their reading rule
 *  has every file read in full, binaries excepted): WebAssembly text, and the C and C++
 *  sources and headers a release build compiles to WebAssembly with an npm package
 *  (@yowasp/clang). A language no npm package compiles is not on it: a build that needs a
 *  native compiler is reported by the build check, so accepting the language would only let
 *  through files nothing builds. A file of one of these is reviewed source, so
 *  unreviewed-source does not put it to the reviewer. */
export const AGENT_READ_EXTENSIONS = new Set([
  ".wat",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".cxx",
  ".hpp",
  ".hh",
  ".hxx",
]);

/** Text that is data, not code: what a file of one of these holds is read as data by
 *  whatever loads it, never run. Text has no magic bytes, so it is named here, while media are
 *  told by their content instead (fileKind). */
export const TEXT_DATA_EXTENSIONS = new Set([
  ".json",
  ".txt",
  ".md",
  ".csv",
  ".xml",
  ".yaml",
  ".yml",
  ".map",
  ".svg",
  ".toml",
  ".lock",
  ".ini",
  ".mod",
  ".sum",
]);

/** The names of the VENDOR file, which declares where an add-on's third-party files come
 *  from (src/normalize/vendor.js), lowercased: matched case-insensitively. */
export const VENDOR_FILE_NAMES = new Set([
  "vendor",
  "vendor.md",
  "vendors",
  "vendors.md",
]);

/** The files every project carries that are no code, by their whole name, lowercased: a
 *  licence, a readme, the VENDOR file, and the dotfiles of the common tools. A name with no
 *  extension, or whose "extension" is the whole name, is matched here before its extension is
 *  asked. */
export const NO_CODE_FILE_NAMES = new Set([
  ...VENDOR_FILE_NAMES,
  "license",
  "copying",
  "readme",
  "changelog",
  "authors",
  "notice",
  ".gitignore",
  ".gitattributes",
  ".npmrc",
  ".npmignore",
  ".editorconfig",
  ".nvmrc",
  ".prettierrc",
  ".prettierignore",
  ".eslintrc",
  ".eslintignore",
  ".babelrc",
]);

/** The content types that say a file is media - an image, a video, a sound or a font - or a
 *  document, as the magic bytes name them (src/lib/content-types.js). An .eot font's own type
 *  is not under font/, so it is named, and so is a PDF, which ships as a manual. */
const MEDIA_TYPE_PREFIXES = ["image/", "video/", "audio/", "font/"];
const MEDIA_TYPES = new Set([
  "application/vnd.ms-fontobject",
  "application/pdf",
]);

/** What a file is, as the review reads it (fileKind). */
export const FILE_KIND = Object.freeze({
  /** Code the checks parse: CODE_EXTENSIONS. */
  CODE: "code",
  /** Source the agent alone reads: AGENT_READ_EXTENSIONS. */
  AGENT_READ: "agent-read",
  /** An archive: ARCHIVE_EXTENSIONS, judged by committed-build-artifact and unused-files. */
  ARCHIVE: "archive",
  /** A WebAssembly module, told by its content type, whatever its name: a binary nobody
   *  reads, judged where it is run (src/checks/rules/wasm-module.js). */
  WASM: "wasm",
  /** Text that is data, a file every project carries, or media or a PDF told by its
   *  content. */
  NO_CODE: "no-code",
  /** Anything else, a binary of any other content type whatever its name included: nothing
   *  in the review reads it. */
  UNKNOWN: "unknown",
});

/**
 * What kind of file a file is, from its name and the content type its magic bytes name.
 * It does the common work and returns the kind, and each check that asks decides what the kind
 * means for it (unreviewed-source, unrecognized-file-type). No list of languages is kept:
 * what the review does not read is everything this does not name.
 * @param {string} file  The add-on-relative path.
 * @param {?string} contentType  Its MIME type from its magic bytes, or null for text.
 * @returns {string}  One of FILE_KIND.
 */
export function fileKind(file, contentType) {
  const ext = extname(file);
  // What the bytes say outranks the name, except for text, which has no magic bytes: the few
  // text formats file-type names (XML, calendar, vCard, WebVTT) are judged by their name.
  if (contentType === "application/wasm") {
    return FILE_KIND.WASM;
  }
  if (
    contentType &&
    (MEDIA_TYPES.has(contentType) ||
      MEDIA_TYPE_PREFIXES.some((prefix) => contentType.startsWith(prefix)))
  ) {
    return FILE_KIND.NO_CODE;
  }
  if (ARCHIVE_EXTENSIONS.has(ext)) {
    return FILE_KIND.ARCHIVE;
  }
  if (
    contentType &&
    !contentType.startsWith("text/") &&
    contentType !== "application/xml"
  ) {
    return FILE_KIND.UNKNOWN;
  }
  if (NO_CODE_FILE_NAMES.has(basename(file).toLowerCase())) {
    return FILE_KIND.NO_CODE;
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return FILE_KIND.CODE;
  }
  if (AGENT_READ_EXTENSIONS.has(ext)) {
    return FILE_KIND.AGENT_READ;
  }
  if (TEXT_DATA_EXTENSIONS.has(ext)) {
    return FILE_KIND.NO_CODE;
  }
  return FILE_KIND.UNKNOWN;
}

/**
 * Lowercased file extension including the dot (e.g. ".html"), or "" when the file
 * has none. Read from the BASENAME: only a file carries an extension, so a dot in
 * a directory (a versioned vendor folder, lib/jquery-3.6.0/LICENSE) leaves the
 * file extensionless rather than lending it one.
 * @param {string} file
 * @returns {string}
 */
export function extname(file) {
  const base = basename(file);
  const i = base.lastIndexOf(".");
  return i === -1 ? "" : base.slice(i).toLowerCase();
}

/**
 * The final path segment of an add-on-relative posix path.
 * @param {string} file
 * @returns {string}
 */
export function basename(file) {
  return file.slice(file.lastIndexOf("/") + 1);
}

/**
 * The directory portion of an add-on-relative posix path, or "" if the path has
 * no directory (a root-level file).
 * @param {string} file
 * @returns {string}
 */
export function dirname(file) {
  const i = file.lastIndexOf("/");
  return i === -1 ? "" : file.slice(0, i);
}

// The line terminators a "**" does not cross (those a regex "." does not match).
const LINE_BREAKS = "\n\r\u2028\u2029";

/**
 * Whether `path` matches a web_accessible_resources style glob: `**` any run, `*` a run
 * without "/", `?` one character but "/", everything else itself. Matched by stepping one
 * row of booleans over the pattern positions per path character, so the time is pattern
 * length times path length - a glob compiled to a regex backtracks exponentially in its
 * number of stars. `**` does not cross a line break.
 * @param {string} glob
 * @param {string} path
 * @returns {boolean}
 */
export function globMatch(glob, path) {
  const STAR = 1;
  const GLOBSTAR = 2;
  const ONE = 3;
  const tokens = [];
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === "*" && glob[i + 1] === "*") {
      tokens.push(GLOBSTAR);
      i++;
    } else if (glob[i] === "*") {
      tokens.push(STAR);
    } else if (glob[i] === "?") {
      tokens.push(ONE);
    } else {
      tokens.push(glob[i]);
    }
  }
  const runs = (t) => t === STAR || t === GLOBSTAR;
  // row[j]: the first j tokens match the path read so far.
  let row = [true];
  for (let j = 0; j < tokens.length; j++) {
    row.push(runs(tokens[j]) && row[j]);
  }
  for (let k = 0; k < path.length; k++) {
    const c = path[k];
    const next = [false];
    for (let j = 0; j < tokens.length; j++) {
      const t = tokens[j];
      if (t === STAR) {
        next.push(next[j] || (row[j + 1] && c !== "/"));
      } else if (t === GLOBSTAR) {
        next.push(next[j] || (row[j + 1] && !LINE_BREAKS.includes(c)));
      } else if (t === ONE) {
        next.push(row[j] && c !== "/");
      } else {
        next.push(row[j] && c === t);
      }
    }
    row = next;
  }
  return row[tokens.length];
}
