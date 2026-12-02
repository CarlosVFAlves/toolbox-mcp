import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./paths.mjs";

/** Version from package.json (tolerates a BOM). */
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8").replace(/^\uFEFF/, "")).version;
