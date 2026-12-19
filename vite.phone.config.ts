import { defineConfig } from "vite";

/**
 * The phone app (npm run phone to try it, npm run build:phone to build): phone/ with relative
 * paths into dist-phone/, ready to host on any static host (it needs https to install and to work
 * offline). Its own public folder holds the manifest, the service worker and the icons.
 */
export default defineConfig({
  root: "phone",
  base: "./",
  publicDir: "public",
  server: { host: true },
  build: {
    outDir: "../dist-phone",
    emptyOutDir: true,
  },
});
