// Node's ESM resolution (TypeScript's "node16"/"nodenext") needs full paths in import specifiers,
// but the sources are written for bundlers ("./flock", "./animals"). After tsc emits the library's
// declarations, point every relative import in them at the real file: "./flock.js",
// "./animals/index.js". The JavaScript already has them (Vite writes them).
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "dist-lib");

function* declarations(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* declarations(path);
    else if (name.endsWith(".d.ts")) yield path;
  }
}

/** "./flock" → "./flock.js"; "./animals" (a folder) → "./animals/index.js"; anything else as is. */
function resolve(fromFile, spec) {
  if (!spec.startsWith(".") || /\.(js|mjs|cjs|json)$/.test(spec)) return spec;
  const base = join(dirname(fromFile), spec);
  if (existsSync(`${base}.d.ts`)) return `${spec}.js`;
  if (existsSync(join(base, "index.d.ts"))) return `${spec}/index.js`;
  return spec;
}

const pattern = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']*)(["'])/g;
for (const file of declarations(root)) {
  const text = readFileSync(file, "utf8");
  const fixed = text.replace(pattern, (_, before, spec, after) => before + resolve(file, spec) + after);
  if (fixed !== text) writeFileSync(file, fixed);
}
