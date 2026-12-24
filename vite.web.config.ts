import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Defense-in-depth fallback CSP for the browser studio when served without external HTTP headers
// (e.g. `vite preview` or self-hosted deployments). The web host also sets HTTP headers for the
// studio and opaque engine frames (`frame-ancestors 'self'`, `sandbox allow-scripts`).
const WEB_STUDIO_CSP =
  "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob: https://api.heyditto.ai/app-artifacts/v1/shares/ https://api.heyditto.ai/app-artifacts/v1/profiles/ https://share.omnisynth.music https://openrouter.ai https://router.heyditto.ai http://127.0.0.1:11434; worker-src 'self' blob:; frame-src 'self';";

export default defineConfig({
  plugins: [solid(), {
    name: "web-policy",
    enforce: "pre",
    transform(code, id) {
      if (id.endsWith("/src/App.css")) return code.replace(/^@import url.*$/m, "");
    },
    transformIndexHtml: { order: "pre", handler: html =>
      html.replace(
        /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/,
        `<meta http-equiv="Content-Security-Policy" content="${WEB_STUDIO_CSP}" />`,
      ) },
  }],
  base: "/workstation/",
  build: { target: "es2022", outDir: "dist-web" },
});
