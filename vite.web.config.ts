import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// The web host sets separate response policies for the studio and opaque engine frames.
export default defineConfig({
  plugins: [solid(), {
    name: "web-policy",
    enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/src/App.css")) return code.replace(/^@import url.*$/m, "");
    },
    transformIndexHtml: { order: "pre", handler: html =>
      html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, "") },
  }],
  base: "/workstation/",
  build: { target: "es2022", outDir: "dist-web" },
});
