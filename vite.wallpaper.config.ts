import { defineConfig } from "vite";

/**
 * The wallpaper build (npm run build:wallpaper): wallpaper.html with relative paths into
 * dist-wallpaper/, then scripts/inline-wallpaper.mjs folds it into one self-contained file,
 * dist-wallpaper/ascii-zoo-wallpaper.html, that runs straight from disk. The demo build is untouched.
 */
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist-wallpaper",
    emptyOutDir: true,
    rollupOptions: { input: "wallpaper.html" },
  },
});
