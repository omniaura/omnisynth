import { defineConfig } from "vite";

// Defense-in-depth fallback CSP for the web Hydra visuals frame (`bun run build:web`) when served
// without external HTTP headers (`vite preview` or self-hosting). Hydra only renders WebGL visuals:
// no network connections, no workers, no media.
// The frame is sandboxed, and in Safari 'self' matches nothing there, so both sites are named too.
const WEB_HYDRA_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'self' https://share.omnisynth.music/workstation/ https://app.omnisynth.music/workstation/ 'unsafe-eval'; worker-src 'none'; connect-src 'none'; media-src 'none'; style-src 'self' https://share.omnisynth.music/workstation/ https://app.omnisynth.music/workstation/ 'unsafe-inline'; img-src 'self' https://share.omnisynth.music/workstation/ https://app.omnisynth.music/workstation/ data: blob:;";

// The isolated Hydra visuals frame (hydra/), served by the bridge asset server at /hydra/.
export default defineConfig(({ mode }) => ({
  root: "hydra",
  base: "./",
  plugins:
    mode === "web"
      ? [
          {
            name: "web-hydra-csp",
            enforce: "pre",
            transformIndexHtml: {
              order: "pre",
              handler: (html) =>
                html.replace(
                  "<head>",
                  `<head><meta http-equiv="Content-Security-Policy" content="${WEB_HYDRA_CSP}" />`,
                ),
            },
          },
        ]
      : [],
  build: { outDir: "../dist/hydra", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 2000 },
}));
