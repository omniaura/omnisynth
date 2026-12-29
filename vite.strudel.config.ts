import { defineConfig } from "vite";

// Defense-in-depth fallback CSP for the web Strudel frame (`bun run build:web`) when served
// without external HTTP headers (`vite preview` or self-hosting). Remote sample fetches are
// disabled in web mode; `connect-src blob: data:` allows only local worklet/blob loads.
// The frame is sandboxed, and in Safari 'self' matches nothing there, so both sites are named too.
const WEB_STRUDEL_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'self' https://share.omnisynth.music/workstation/ https://app.omnisynth.music/workstation/ 'unsafe-eval' blob:; worker-src blob:; connect-src blob: data:; media-src 'none'; style-src 'self' https://share.omnisynth.music/workstation/ https://app.omnisynth.music/workstation/ 'unsafe-inline';";

export default defineConfig(({ mode }) => ({
  root: "strudel",
  base: "./",
  plugins:
    mode === "web"
      ? [
          {
            name: "web-strudel-csp",
            enforce: "pre",
            transformIndexHtml: {
              order: "pre",
              handler: (html) =>
                html.replace(
                  "<head>",
                  `<head><meta http-equiv="Content-Security-Policy" content="${WEB_STRUDEL_CSP}" />`,
                ),
            },
          },
        ]
      : [],
  build: { outDir: "../dist/strudel", emptyOutDir: true, target: "es2022" },
}));
