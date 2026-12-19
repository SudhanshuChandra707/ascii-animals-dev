// Fold the wallpaper build into one HTML file that runs from disk (file://), where browsers won't
// load module scripts from other files: the script goes inline, and the mono font goes in as a
// data URL. Writes dist-wallpaper/ascii-zoo-wallpaper.html.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist-wallpaper");
let html = readFileSync(join(out, "wallpaper.html"), "utf8");

// <script type="module" crossorigin src="./assets/wallpaper-XXXX.js"></script> → inline.
html = html.replace(/<script type="module"[^>]*src="\.\/([^"]+)"[^>]*><\/script>/, (_, src) => {
  // A "</script" inside the code would end the tag early.
  const js = readFileSync(join(out, src), "utf8").replace(/<\/script/gi, "<\\/script");
  return `<script type="module">\n${js}\n</script>`;
});
if (/src="\.\/assets\//.test(html)) throw new Error("inline-wallpaper: a script was left un-inlined");

const font = readFileSync(join(root, "public", "fonts", "geist-mono-latin.woff2")).toString("base64");
const face = `<style data-inline-font>@font-face{font-family:"Geist Mono";font-weight:600;font-display:swap;src:url(data:font/woff2;base64,${font}) format("woff2")}</style>`;
html = html.replace("</head>", `    ${face}\n  </head>`);

writeFileSync(join(out, "ascii-zoo-wallpaper.html"), html);
