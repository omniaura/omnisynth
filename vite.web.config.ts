import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Defense-in-depth fallback CSP for the browser studio when served without external HTTP headers
// (e.g. `vite preview` or self-hosted deployments). The web host also sets HTTP headers for the
// studio and opaque engine frames (`frame-ancestors 'self'`, `sandbox allow-scripts`).
const WEB_STUDIO_CSP =
  "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob: https://api.heyditto.ai/token https://api.heyditto.ai/userinfo https://api.heyditto.ai/app-artifacts/v1/ https://share.omnisynth.music https://openrouter.ai https://router.heyditto.ai http://127.0.0.1:11434; worker-src 'self' blob:; frame-src 'self';";

// What a message app shows for a shared song. The song itself stays in the part of the link
// that is never sent to a server, so every link has the same card.
const PREVIEW = `
    <meta property="og:title" content="A friend sent you a song 🎵" />
    <meta property="og:description" content="Tap to play it, take it apart and make your own." />
    <meta property="og:image" content="https://share.omnisynth.music/workstation/share-card.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:site_name" content="OmniSynth" />
    <meta name="twitter:card" content="summary_large_image" />`;

export default defineConfig({
  plugins: [solid(), {
    name: "web-policy",
    enforce: "pre",
    transformIndexHtml: { order: "pre", handler: html =>
      html.replace(
        /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/,
        `<meta http-equiv="Content-Security-Policy" content="${WEB_STUDIO_CSP}" />${PREVIEW}`,
      ) },
  }],
  base: "/workstation/",
  build: { target: "es2022", outDir: "dist-web" },
});
