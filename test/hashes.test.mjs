// windows/admin/SHA256SUMS.txt must match the files it lists (run `npm run hashes` after editing them).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SUMS_FILE, compute } from "../scripts/hashes.mjs";

test("SHA256SUMS.txt is up to date", () => {
  assert.ok(fs.existsSync(SUMS_FILE), "run: npm run hashes");
  assert.equal(fs.readFileSync(SUMS_FILE, "utf8"), compute(), "stale hashes: run `npm run hashes` and commit the result");
});
