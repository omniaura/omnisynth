import { defineConfig } from "vite";
export default defineConfig({
  root: "strudel",
  base: "./",
  build: { outDir: "../dist/strudel", emptyOutDir: true, target: "es2022" },
});
