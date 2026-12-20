/* global process, console */
// Capture wallpaper/preview.jpg, the Wallpaper Engine preview, from the built single-file wallpaper
// with a headless Chromium browser (npm run wallpaper:preview, after npm run build:wallpaper).
// The preview is committed, so this only needs running when the look changes. Set BROWSER to a
// Chromium-based browser's executable if none of the usual ones is found.
//   node scripts/wallpaper-preview.mjs [query]   (default: the pond at night)
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = join(root, "dist-wallpaper", "ascii-zoo-wallpaper.html");
const out = join(root, "wallpaper", "preview.jpg");
if (!existsSync(page)) throw new Error("wallpaper-preview: run npm run build:wallpaper first");

const candidates = [
  process.env.BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].filter(Boolean);
const browser = candidates.find((p) => existsSync(p));
if (!browser) throw new Error("wallpaper-preview: no Chromium browser found; set BROWSER");

const query = process.argv[2] ?? "scene=pond&theme=dark&weather=clear&cycle=0";
const profile = mkdtempSync(join(tmpdir(), "ascii-zoo-preview-"));
try {
  execFileSync(
    browser,
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--hide-scrollbars",
      // Square: Wallpaper Engine shows previews in a square grid.
      "--window-size=900,900",
      // A moment to draw. (Much longer and some browsers hand back a blank frame; and
      // --virtual-time-budget hangs on this page.)
      "--timeout=5000",
      `--screenshot=${out}`,
      `${pathToFileURL(page).href}?${query}`,
    ],
    { stdio: "ignore", timeout: 60_000 },
  );
} finally {
  rmSync(profile, { recursive: true, force: true });
}
console.log(`wallpaper-preview: ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
