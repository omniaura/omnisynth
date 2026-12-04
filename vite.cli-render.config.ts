import { defineConfig } from "vite";

// Headless render page for the omnisynth CLI (cli/render-page). Built on demand
// by cli/render.ts into dist-cli/render-page and served from 127.0.0.1.
export default defineConfig({
  root: "cli/render-page",
  base: "./",
  logLevel: "warn",
  build: { outDir: "../../dist-cli/render-page", emptyOutDir: false, target: "es2022", chunkSizeWarningLimit: 8000, reportCompressedSize: false },
});
