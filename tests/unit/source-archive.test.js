// The linter's extraction of a submitted source archive (src/addon/source-archive.js): every
// type ATN accepts gives the same tree, a wrapping archive is unpacked in its place, an archive
// inside the source stays packed, links are created and never followed, and every entry it will
// not take refuses the whole archive, leaving nothing behind. The archives are committed under
// tests/fixtures/source-archives/, whose README says how each was made.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

import {
  extractSourceArchive,
  isSourceArchive,
} from "../../src/addon/source-archive.js";

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "source-archives"
);

/** The tree every `source.*` fixture holds, file by file. */
const TREE = {
  "README.md": "# Pebble Sorter\n\nBuild with `npm ci && npm run build`.\n",
  "package.json": '{"name":"pebble-sorter","version":"1.0.0"}\n',
  "src/lib/sort.js": "export const sort = (a) => [...a].sort();\n",
  "src/main.js":
    'import { sort } from "./lib/sort.js";\nconsole.log(sort([3, 1, 2]));\n',
};

/** A fresh folder to extract into: `sca/` inside a temporary one, not there yet. */
function destination() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wl-sca-")), "sca");
}

/** Every regular file under `dir`, by its path relative to it, with its text. */
function filesOf(dir) {
  const out = {};
  const walk = (at, rel) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const key = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(path.join(at, e.name), key);
      } else if (e.isFile()) {
        out[key] = fs.readFileSync(path.join(at, e.name), "utf8");
      }
    }
  };
  walk(dir, "");
  return out;
}

/** Extract `fixture` and expect it refused with `why`, leaving no folder behind. */
async function refusedWith(fixture, why, opts) {
  const dest = destination();
  const archive = path.join(FIXTURES, fixture);
  await assert.rejects(extractSourceArchive(archive, dest, opts), (err) => {
    assert.ok(
      err.message.startsWith(
        `Could not extract the source archive ${archive}: `
      ),
      err.message
    );
    assert.ok(err.message.includes(why), err.message);
    return true;
  });
  assert.ok(!fs.existsSync(dest), `${fixture}: nothing is left behind`);
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
}

for (const name of [
  "source.zip",
  "source.tar",
  "source.7z",
  "source.tar.gz",
  "source.tgz",
  "source.tbz",
  "source.txz",
  "source.tar.bz2",
  "source.tar.xz",
]) {
  test(`a ${name.slice("source".length)} source archive extracts to its tree`, async () => {
    const dest = destination();
    await extractSourceArchive(path.join(FIXTURES, name), dest);
    assert.deepEqual(filesOf(dest), TREE);
    fs.rmSync(path.dirname(dest), { recursive: true, force: true });
  });
}

// The type is read from the content: ATN renames an upload, so the name says nothing.
test("an archive is told by its content, not its name", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wl-renamed-"));
  const renamed = path.join(dir, "src-1.0.tar_UubDLRC.gz");
  fs.copyFileSync(path.join(FIXTURES, "source.tar.xz"), renamed);
  const dest = path.join(dir, "sca");
  await extractSourceArchive(renamed, dest);
  assert.deepEqual(filesOf(dest), TREE);
  assert.equal(isSourceArchive(Buffer.from("just text, long enough")), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A layer holding a single accepted archive is a wrapping, unpacked in its place until the
// source appears: here a .zip holding only a renamed .tar.gz.
test("an archive holding only another archive is unpacked until the source appears", async () => {
  const dest = destination();
  await extractSourceArchive(path.join(FIXTURES, "nested.zip"), dest);
  assert.deepEqual(filesOf(dest), TREE);
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
});

// An archive beside other files is part of the source, kept packed for the review to report.
test("an archive inside the source, beside other files, stays packed", async () => {
  const dest = destination();
  await extractSourceArchive(path.join(FIXTURES, "beside.tar.gz"), dest);
  const files = Object.keys(filesOf(dest)).sort();
  assert.deepEqual(files, [...Object.keys(TREE), "vendor/lib.zip"].sort());
  assert.deepEqual(
    fs.readFileSync(path.join(dest, "vendor", "lib.zip")),
    fs.readFileSync(path.join(FIXTURES, "source.zip"))
  );
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
});

// A dot-folder is kept but written empty, whether the archive names the folder itself or only
// what is in it; a dotfile is a file and is written.
test("a dot-folder is extracted empty, and a dotfile is kept", async () => {
  const zip = new AdmZip();
  zip.addFile("src/main.js", Buffer.from("x;\n"));
  zip.addFile(".npmrc", Buffer.from("save-exact=true\n"));
  zip.addFile(".git/HEAD", Buffer.from("ref: refs/heads/main\n"));
  zip.addFile(".git/hooks/pre-commit.sample", Buffer.from("#!/bin/sh\n"));
  zip.addFile("src/.cache/", Buffer.alloc(0));
  zip.addFile("src/.cache/build.bin", Buffer.from("x"));
  const archive = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "wl-dot-")),
    "source.zip"
  );
  zip.writeZip(archive);
  const dest = destination();
  await extractSourceArchive(archive, dest);
  assert.deepEqual(Object.keys(filesOf(dest)).sort(), [
    ".npmrc",
    "src/main.js",
  ]);
  assert.deepEqual(fs.readdirSync(path.join(dest, ".git")), []);
  assert.deepEqual(fs.readdirSync(path.join(dest, "src", ".cache")), []);
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
  fs.rmSync(path.dirname(archive), { recursive: true, force: true });
});

// A link is created as stored, pointing in or out, and never followed: the walk records where
// it points and sca-invalid-symlink judges it.
test("a symbolic link is created as stored and never followed", async () => {
  const dest = destination();
  await extractSourceArchive(path.join(FIXTURES, "links.tar"), dest);
  assert.deepEqual(filesOf(dest), TREE);
  for (const [name, target] of [
    ["src/inside.js", "lib/sort.js"],
    ["src/outside.js", "../../outside.txt"],
  ]) {
    const at = path.join(dest, ...name.split("/"));
    assert.ok(fs.lstatSync(at).isSymbolicLink(), name);
    assert.equal(fs.readlinkSync(at), target, name);
  }
  assert.ok(!fs.existsSync(path.join(path.dirname(dest), "..", "outside.txt")));
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
});

test("an entry that steps out of the folder is refused", async () => {
  await refusedWith("dotdot.tar", 'named "../x.txt", which leaves the archive');
  await refusedWith(
    "absolute.tar",
    'named "/abs/x.txt", which leaves the archive'
  );
  await refusedWith(
    "backslash.tar",
    'named "a\\b.txt", which leaves the archive'
  );
});

// A name inside a stored link would be written wherever the link points.
test("an entry inside a stored link is refused before it is written", async () => {
  await refusedWith(
    "through-link.tar",
    'its entry "lib/z.txt" lies inside the symbolic link "lib"'
  );
});

test("an archive naming one path twice is refused", async () => {
  await refusedWith("twice.tar", "it names one path twice");
  await refusedWith("file-then-folder.tar", "it names one path twice");
});

// Every name is judged before anything of it is written: a file named as a link before it
// would be written wherever that link points.
test("a file named as a link before it is refused before it is written", async () => {
  const dest = destination();
  const victim = path.resolve(dest, "../../victim.txt");
  const before = fs.existsSync(victim) ? fs.readFileSync(victim) : null;
  await refusedWith("link-then-file.tar", "it names one path twice");
  assert.deepEqual(
    fs.existsSync(victim) ? fs.readFileSync(victim) : null,
    before
  );
});

// A case-insensitive disk takes `Lib` for the link `lib`, so names are compared case-folded.
test("an entry inside a stored link in another case is refused", async () => {
  await refusedWith(
    "through-link-case.tar",
    'its entry "Lib/z.txt" lies inside the symbolic link "lib"'
  );
});

test("an entry whose name is not UTF-8 is refused", async () => {
  await refusedWith(
    "latin1-name.tar",
    "it holds an entry whose name is not UTF-8"
  );
});

// libarchive ends a cut archive's entries as it ends a whole one's: cut between entries, or
// inside one's data, it is refused, never extracted as far as it goes.
test("an archive cut short is refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wl-cut-"));
  const whole = fs.readFileSync(path.join(FIXTURES, "source.tar"));
  for (const [at, why] of [
    [1000, "libarchive could not read it to the end: Truncated input file"],
    [1536, 'its entry "package.json" could not be extracted'],
  ]) {
    const cut = path.join(dir, `cut-${at}.tar`);
    fs.writeFileSync(cut, whole.subarray(0, at));
    const dest = path.join(dir, `sca-${at}`);
    await assert.rejects(extractSourceArchive(cut, dest), (err) => {
      assert.ok(err.message.includes(why), err.message);
      return true;
    });
    assert.ok(!fs.existsSync(dest), at);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a hard link is refused", async () => {
  await refusedWith("hardlink.tar", 'its entry "b.txt" is a hard link');
});

test("an encrypted entry is refused", async () => {
  await refusedWith("encrypted.zip", 'its entry "README.md" is encrypted');
});

// zstd and rar are archives ATN does not accept, so neither is read.
test("an archive of a type ATN does not accept is refused", async () => {
  await refusedWith(
    "source.tar.zst",
    "it is none of the archive types ATN accepts (.zip, .tar, .7z"
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wl-rar-"));
  const rar = path.join(dir, "source.rar");
  fs.writeFileSync(
    rar,
    Buffer.concat([Buffer.from("Rar!\x1a\x07\x00", "latin1"), Buffer.alloc(64)])
  );
  const dest = path.join(dir, "sca");
  await assert.rejects(
    extractSourceArchive(rar, dest),
    /none of the archive types/
  );
  assert.ok(!fs.existsSync(dest));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an archive that unpacks past the cap is refused", async () => {
  await refusedWith("source.tar.gz", "it unpacks to more than 100 bytes", {
    maxBytes: 100,
  });
});
