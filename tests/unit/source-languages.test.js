// What the review reads: fileKind (src/util/files.js) over a file's name and the content type
// its magic bytes name (src/lib/content-types.js), and the check that puts every file of a
// source archive the review does not read to the reviewer (unreviewed-source).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileKind, FILE_KIND } from "../../src/util/files.js";
import { contentTypesOf } from "../../src/lib/content-types.js";
import { locusMinter } from "../../src/addon/load.js";
import { ARTIFACT_SCA } from "../../src/lib/artifacts.js";
import unreviewedSource from "../../src/checks/rules/unreviewed-source.js";

const MEDIA = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "media"
);

/** A source artifact over the given files, as a check reads it. */
function source(files) {
  const map = new Map(
    Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])
  );
  return { files: map, store: map, at: locusMinter(ARTIFACT_SCA) };
}

// Every media type the old suffix list named is told by its magic bytes instead. A type
// file-type cannot name would be reviewed as unknown, so this is the proof the content test
// covers what the list did.
test("every media sample is no code, by its content type", async () => {
  const files = Object.fromEntries(
    fs
      .readdirSync(MEDIA)
      .map((name) => [name, fs.readFileSync(path.join(MEDIA, name))])
  );
  const types = await contentTypesOf(source(files));
  const exts = Object.keys(files).map((name) => path.extname(name));
  assert.deepEqual(exts.sort(), [
    ".avif",
    ".bmp",
    ".eot",
    ".gif",
    ".ico",
    ".jpg",
    ".mp3",
    ".mp4",
    ".ogg",
    ".otf",
    ".png",
    ".ttf",
    ".wav",
    ".webm",
    ".webp",
    ".woff",
    ".woff2",
  ]);
  for (const name of Object.keys(files)) {
    assert.equal(
      fileKind(name, types.get(name) ?? null),
      FILE_KIND.NO_CODE,
      `${name}: ${types.get(name)}`
    );
  }
});

test("fileKind names code, agent-read source, archives and text, and the rest is unknown", () => {
  const cases = [
    ["src/a.ts", FILE_KIND.CODE],
    ["page.html", FILE_KIND.CODE],
    ["src/wasm/words.wat", FILE_KIND.AGENT_READ],
    ["src/c/vowels.c", FILE_KIND.AGENT_READ],
    ["src/c/vowels.hpp", FILE_KIND.AGENT_READ],
    ["dist.zip", FILE_KIND.ARCHIVE],
    ["package.json", FILE_KIND.NO_CODE],
    ["Cargo.lock", FILE_KIND.NO_CODE],
    ["LICENSE", FILE_KIND.NO_CODE],
    ["docs/README", FILE_KIND.NO_CODE],
    [".gitignore", FILE_KIND.NO_CODE],
    // The VENDOR file, by every name it may have.
    ["VENDOR", FILE_KIND.NO_CODE],
    ["src/Vendors", FILE_KIND.NO_CODE],
    ["VENDOR.md", FILE_KIND.NO_CODE],
    // Go and Rust: no npm package compiles them.
    ["cmd/main.go", FILE_KIND.UNKNOWN],
    ["src/lib.rs", FILE_KIND.UNKNOWN],
    ["build.sh", FILE_KIND.UNKNOWN],
    ["tools/gen.py", FILE_KIND.UNKNOWN],
    ["Makefile", FILE_KIND.UNKNOWN],
    ["words.wasm", FILE_KIND.UNKNOWN],
    // A name alone says nothing of media: a .png with no image's bytes is unknown.
    ["icon.png", FILE_KIND.UNKNOWN],
  ];
  for (const [file, kind] of cases) {
    assert.equal(fileKind(file, null), kind, file);
  }
  assert.equal(fileKind("icon.png", "image/png"), FILE_KIND.NO_CODE);
  assert.equal(
    fileKind("font.eot", "application/vnd.ms-fontobject"),
    FILE_KIND.NO_CODE
  );
  // A binary that is no media, an executable say, stays unknown.
  assert.equal(fileKind("tool", "application/x-elf"), FILE_KIND.UNKNOWN);
  // What the bytes say outranks the name: a binary named as text, a licence or code is
  // unknown.
  // A WebAssembly module is one under any name, judged where it runs.
  assert.equal(
    fileKind("vendor/core.json", "application/wasm"),
    FILE_KIND.WASM
  );
  assert.equal(fileKind("words.wasm", "application/wasm"), FILE_KIND.WASM);
  assert.equal(fileKind("LICENSE", "application/x-elf"), FILE_KIND.UNKNOWN);
  assert.equal(fileKind("lib.js", "application/x-elf"), FILE_KIND.UNKNOWN);
  // Text has no magic bytes: the text formats file-type names are judged by their name.
  assert.equal(fileKind("data.xml", "application/xml"), FILE_KIND.NO_CODE);
  assert.equal(fileKind("subs.vtt", "text/vtt"), FILE_KIND.UNKNOWN);
  // A PDF is no code. An archive stays an archive whatever its content type.
  assert.equal(fileKind("manual.pdf", "application/pdf"), FILE_KIND.NO_CODE);
  assert.equal(fileKind("pkg.zip", "application/zip"), FILE_KIND.ARCHIVE);
});

test("unreviewed-source asks about every file of the source the review does not read", async () => {
  const artifact = source({
    "src/background.js": "globalThis.x = 1;",
    "src/wasm/words.wat": "(module)",
    "src/lib.rs": "fn main() {}",
    "src/c/vowels.c": "int count_vowels(void) { return 0; }",
    // An executable named as text.
    "notes.txt": Buffer.from([
      0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x3e, 0x00, 0x01, 0x00, 0x00, 0x00,
    ]),
    // A WebAssembly module, under any name, is wasm-module's.
    "lib/core.bin": Buffer.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]),
    Makefile: "all:\n\ttrue\n",
    "package.json": "{}",
    LICENSE: "MIT",
    "icon.png": fs.readFileSync(path.join(MEDIA, "sample.png")),
    "fake.png": "not an image",
    "dist.zip": "PK",
  });
  const ctx = {
    artifact,
    contentTypes: () => contentTypesOf(artifact),
  };
  const { findings, escalations } = await unreviewedSource.run(ctx);
  assert.deepEqual(findings, []);
  assert.deepEqual(escalations.map((e) => e.file).sort(), [
    "Makefile",
    "fake.png",
    "notes.txt",
    "src/lib.rs",
  ]);
  assert.equal(
    escalations.find((e) => e.file === "Makefile").item,
    "no extension"
  );
});
