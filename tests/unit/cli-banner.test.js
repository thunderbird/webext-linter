// Unit test for the run banner: every run opens with one line naming the tool
// and its version (`webext-linter <version>`).

import { test } from "node:test";
import assert from "node:assert/strict";

import { runBanner } from "../../src/cli.js";

test("runBanner is one line with the tool's version", () => {
  assert.match(runBanner(), /^webext-linter \d+\.\d+\.\d+$/);
});
