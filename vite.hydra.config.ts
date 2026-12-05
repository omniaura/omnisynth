import { defineConfig } from "vite";

// The isolated Hydra visuals frame (hydra/), served by the bridge asset server at /hydra/.
export default defineConfig({
  root: "hydra",
  base: "./",
  build: { outDir: "../dist/hydra", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 2000 },
});
