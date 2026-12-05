import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Renderer-only build; the Electron main and preload join in layer 3.
export default defineConfig({
  plugins: [solid()],
  base: "./",
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2022", outDir: "dist" },
});
