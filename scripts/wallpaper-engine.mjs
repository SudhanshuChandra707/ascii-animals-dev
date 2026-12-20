/* global console */
// Make the Wallpaper Engine project folder, dist-wallpaper/wallpaper-engine/, from the single-file
// wallpaper (run after inline-wallpaper.mjs): index.html, preview.jpg, and project.json generated
// by wallpaper/project.ts from the settings model, so its properties always list every scene and
// animal. In Wallpaper Engine: Create wallpaper → Open wallpaper, pick index.html (or copy the
// folder into wallpaper_engine/projects/myprojects/).
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const single = join(root, "dist-wallpaper", "ascii-zoo-wallpaper.html");
const out = join(root, "dist-wallpaper", "wallpaper-engine");
if (!existsSync(single)) throw new Error("wallpaper-engine: build the wallpaper first (dist-wallpaper/ascii-zoo-wallpaper.html is missing)");

// project.ts is TypeScript importing the library: let Vite load it.
const server = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false } });
let project;
try {
  const { wallpaperEngineProject } = await server.ssrLoadModule("/wallpaper/project.ts");
  project = wallpaperEngineProject("preview.jpg");
} finally {
  await server.close();
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFileSync(single, join(out, "index.html"));
copyFileSync(join(root, "wallpaper", "preview.jpg"), join(out, "preview.jpg"));
writeFileSync(join(out, "project.json"), JSON.stringify(project, null, 2) + "\n");
console.log(`wallpaper-engine: ${Object.keys(project.general.properties).length} properties → dist-wallpaper/wallpaper-engine/`);
