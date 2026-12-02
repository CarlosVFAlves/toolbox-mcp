#!/usr/bin/env node
// Writes windows/admin/SHA256SUMS.txt: the hashes a human compares against what the installer prints before typing YES.
// Run `npm run hashes` after changing any file listed here; a test fails if the file is stale. Publish the same lines in each release.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SUMS_FILE = path.join(ROOT, "windows", "admin", "SHA256SUMS.txt");
export const FILES = [
  "windows/admin/admin-helper.ps1",
  "windows/admin/helper-launch.vbs",
  "windows/admin/install-admin.ps1",
  "windows/admin/uninstall-admin.ps1",
  "windows/i18n/en.json",
  "windows/i18n/pt-BR.json",
  "windows/tray.ps1",
  "windows/tray-launch.vbs",
];

export function compute() {
  return FILES.map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, f))).digest("hex")}  ${f}`).join("\n") + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(SUMS_FILE, compute());
  console.log(`wrote ${path.relative(ROOT, SUMS_FILE)}`);
}
