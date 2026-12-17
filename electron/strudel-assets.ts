import { app } from "electron";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { ServerResponse } from "node:http";

// Only the separately built, unprivileged frames are served here: the Strudel
// audio engine (/strudel/) and the Hydra visuals (/hydra/). Their HTTP origin
// differs from the credentialed file:// application, and neither frame gets
// the app's preload. Packaged production builds only allow `file:` ancestors.
function frameCsp(frame: "strudel" | "hydra"): string {
  const ancestors = app.isPackaged
    ? "frame-ancestors file:"
    : "frame-ancestors file: http://localhost:1420 http://127.0.0.1:1420";
  const frames = {
    strudel: `default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src blob:; connect-src 'self' https: data: blob:; media-src 'none'; style-src 'self' 'unsafe-inline'; ${ancestors}`,
    // Visuals only draw: no network, no workers, no media beyond what WebGL needs.
    hydra: `default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'self' 'unsafe-eval'; worker-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; ${ancestors}`,
  } as const;
  return frames[frame];
}
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };

export async function serveFrame(frame: "strudel" | "hydra", pathname: string, res: ServerResponse): Promise<void> {
  const root = resolve(app.getAppPath(), "dist", frame);
  try {
    const file = resolve(root, decodeURIComponent(pathname.slice(`/${frame}/`.length)) || "index.html");
    if (!file.startsWith(root + sep)) { res.writeHead(404).end(); return; }
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
    const ext = extname(realFile);
    const mime = Object.hasOwn(MIME, ext) ? MIME[ext] : undefined;
    if (!realFile.startsWith(realRoot + sep) || !mime || !(await stat(realFile)).isFile()) { res.writeHead(404).end(); return; }
    const data = await readFile(realFile);
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", frameCsp(frame));
    res.setHeader("Permissions-Policy", "microphone=(), camera=(), display-capture=(), geolocation=(), midi=(), usb=(), hid=(), serial=()");
    // The Hydra frame runs with an opaque origin (sandbox without allow-same-origin),
    // so its module scripts are cross-origin fetches. These are public build files.
    if (frame === "hydra") res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(data);
  } catch { res.writeHead(404).end(); }
}
