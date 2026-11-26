import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnvFile } from "../src/env.js";

test(".env: quotes, comments, export, and the shell wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "env-"));
  const file = join(dir, ".env");
  writeFileSync(file, '# comment\nT_A=plain\nexport T_B="quoted value"\nT_C=\'single\'\nT_D=value # trailing comment\n\nT_E=from-file\nnot a line\n');
  process.env.T_E = "from-shell";
  const loaded = loadEnvFile(file);
  assert.deepEqual(loaded, ["T_A", "T_B", "T_C", "T_D"]);
  assert.equal(process.env.T_A, "plain");
  assert.equal(process.env.T_B, "quoted value");
  assert.equal(process.env.T_C, "single");
  assert.equal(process.env.T_D, "value");
  assert.equal(process.env.T_E, "from-shell");
  assert.deepEqual(loadEnvFile(join(dir, "missing.env")), []);
});
