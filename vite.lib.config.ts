import { defineConfig } from "vite";

/**
 * Library build (npm run build:lib): ESM modules in dist-lib/, one file per source module so
 * bundlers can tree-shake. Declarations are emitted next to them by tsc -p tsconfig.build.json.
 * The demo site build (vite build) is untouched.
 */
export default defineConfig({
  publicDir: false,
  plugins: [
    {
      // Rollup can't keep a module-level "use client" when bundling (and warns about it), so blank it
      // out (same length, so source maps still line up) and add it back to react.js with a banner.
      name: "move-use-client-to-banner",
      enforce: "pre",
      transform(code, id) {
        if (!id.endsWith("/src/react.tsx")) return;
        return { code: code.replace(/^(["'])use client\1;?/, (m) => " ".repeat(m.length)), map: null };
      },
    },
  ],
  build: {
    outDir: "dist-lib",
    emptyOutDir: true,
    target: "es2022",
    minify: false,
    sourcemap: true,
    lib: {
      entry: { index: "src/index.ts", react: "src/react.tsx", cli: "src/cli.ts" },
      formats: ["es"],
    },
    rollupOptions: {
      external: ["react", "react/jsx-runtime", "react-dom"],
      output: {
        preserveModules: true,
        preserveModulesRoot: "src",
        entryFileNames: "[name].js",
        // react.js is a client component; cli.js is the `ascii-animals` command.
        banner: (chunk) => (chunk.name === "react" ? '"use client";' : chunk.name === "cli" ? "#!/usr/bin/env node" : ""),
      },
    },
  },
});
