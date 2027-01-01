// Live Chromium smoke tests for desktop & CLI <style> CSS guard bypasses:
// 1. WHATWG DOM §4.2.5 variadic insertion node-deduplication (repeated Text node / DocumentFragment child).
// 2. CLI render-host coercion-order TOCTOU on textContent, nodeValue, outerText, insertData, replaceData.
// 3. Blink HTMLElement.{innerText,outerText} CR/LF -> <br> token-fusing differential.
import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { openRenderHost } from "../../browser.ts";
import { urlPolicy } from "../../samples.ts";

const OVERSIZED_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAA//8AAP//CAIAAAAAAAAA";

test("CLI render host blocks variadic DOM deduplication, coercion-order TOCTOU, and innerText newline CSS bypasses", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    const res = await host.page.evaluate((b64: string) => {
      const mustThrow = (fn: () => void): boolean => {
        try {
          fn();
          return false;
        } catch {
          return true;
        }
      };

      const variadicRepeatedNode = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sep = document.createTextNode("z");
        s.replaceChildren(
          "body{backdrop-filt",
          sep,
          "er:bl",
          sep,
          "ur(99999px);background-image:url(d",
          sep,
          `ata:image/png;base64,${b64})}/*`,
          sep,
        );
      });

      const variadicFragDedup = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sep = document.createTextNode("z");
        const frag = document.createDocumentFragment();
        frag.append("div{fil", sep, "ter:blur(99999px)}/*");
        s.append(frag, sep);
      });

      const textContentToctou = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const t = document.createTextNode("");
        (t as unknown as { textContent: unknown }).textContent = {
          toString() {
            s.appendChild(t);
            return `body{backdrop-filter:blur(99999px);background-image:url(data:image/png;base64,${b64})}`;
          },
        };
      });

      const nodeValueToctou = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const t = document.createTextNode("");
        (t as unknown as { nodeValue: unknown }).nodeValue = {
          toString() {
            s.appendChild(t);
            return "p{filter:blur(88888px)}";
          },
        };
      });

      const outerTextToctou = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sp = document.createElement("span");
        (sp as unknown as { outerText: unknown }).outerText = {
          toString() {
            s.appendChild(sp);
            return "a{backdrop-filter:blur(77777px)}";
          },
        };
      });

      const insertDataToctou = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const t = document.createTextNode("h1{background-image:url(x");
        s.appendChild(t);
        t.insertData(
          {
            valueOf() {
              t.data = "h1{background-image:url(d";
              return 25;
            },
          } as unknown as number,
          `ata:image/png;base64,${b64})}`,
        );
      });

      const replaceDataToctou = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const t = document.createTextNode("h2{backdrop-filtx");
        s.appendChild(t);
        t.replaceData(
          {
            valueOf() {
              t.data = "h2{backdrop-filte";
              return 17;
            },
          } as unknown as number,
          0,
          "r:blur(66666px)}",
        );
      });

      const innerTextNewline = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        s.innerText = "body{backdrop-fil\nter:blur(99999px)}";
      });

      const benignAllowed = !mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const a = document.createTextNode("body{color:");
        const b = document.createTextNode("inherit}");
        s.replaceChildren(a, b);
      });

      return {
        variadicRepeatedNode,
        variadicFragDedup,
        textContentToctou,
        nodeValueToctou,
        outerTextToctou,
        insertDataToctou,
        replaceDataToctou,
        innerTextNewline,
        benignAllowed,
      };
    }, OVERSIZED_PNG_B64);

    assert.equal(res.variadicRepeatedNode, true, "CLI host must block repeated-Text-node variadic CSS stitching");
    assert.equal(res.variadicFragDedup, true, "CLI host must block DocumentFragment + repeated-child CSS stitching");
    assert.equal(res.textContentToctou, true, "CLI host must block Node.prototype.textContent coercion TOCTOU");
    assert.equal(res.nodeValueToctou, true, "CLI host must block Node.prototype.nodeValue coercion TOCTOU");
    assert.equal(res.outerTextToctou, true, "CLI host must block HTMLElement.prototype.outerText coercion TOCTOU");
    assert.equal(res.insertDataToctou, true, "CLI host must block CharacterData.prototype.insertData coercion TOCTOU");
    assert.equal(res.replaceDataToctou, true, "CLI host must block CharacterData.prototype.replaceData coercion TOCTOU");
    assert.equal(res.innerTextNewline, true, "CLI host must block innerText CR/LF -> <br> token-fusing CSS bypass");
    assert.equal(res.benignAllowed, true, "benign variadic style replacement must continue working");
  } finally {
    await host.close();
  }
});

test("desktop frame sandbox blocks variadic DOM deduplication and innerText/outerText newline CSS bypasses", async () => {
  const desktopBundle = buildSync({
    stdin: {
      contents: `
        import { installGraphicsAllocationGuards, assertSafeCssDataImages } from "./shared/graphics-budget.ts";
        import { installUntrustedFrameSandbox } from "./shared/frame-sandbox.ts";
        installGraphicsAllocationGuards({ label: "desktop-smoke" });
        installUntrustedFrameSandbox({ label: "desktop-smoke", assertSafeCss: assertSafeCssDataImages });
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
  }).outputFiles[0].text;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(desktopBundle);
    await page.goto("data:text/html,<!doctype html><html><head></head><body>ok</body></html>");
    const res = await page.evaluate((b64: string) => {
      const mustThrow = (fn: () => void): boolean => {
        try {
          fn();
          return false;
        } catch {
          return true;
        }
      };

      const variadicRepeatedNode = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sep = document.createTextNode("z");
        s.replaceChildren(
          "body{backdrop-filt",
          sep,
          "er:bl",
          sep,
          "ur(99999px);background-image:url(d",
          sep,
          `ata:image/png;base64,${b64})}/*`,
          sep,
        );
      });

      const variadicFragDedup = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sep = document.createTextNode("z");
        const frag = document.createDocumentFragment();
        frag.append("div{fil", sep, "ter:blur(99999px)}/*");
        s.append(frag, sep);
      });

      const innerTextNewline = mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        s.innerText = "body{backdrop-fil\r\nter:blur(99999px)}";
      });

      const outerTextNewline = mustThrow(() => {
        const s = document.createElement("style");
        const sp = document.createElement("span");
        s.appendChild(sp);
        document.head.appendChild(s);
        sp.outerText = "body{fil\nter:blur(99999px)}";
      });

      // Passing the same node BEFORE a DocumentFragment that originally contained it must match
      // WHATWG DOM §4.2.5 (the node moves out of the fragment on first encounter, so the fragment
      // does not re-emit it at the end).
      const preFragOrderSafe = !mustThrow(() => {
        const s = document.createElement("style");
        document.head.appendChild(s);
        const sep = document.createTextNode("z");
        const frag = document.createDocumentFragment();
        frag.append(sep);
        s.replaceChildren("body{color:", sep, "red}", frag);
      });

      return {
        variadicRepeatedNode,
        variadicFragDedup,
        innerTextNewline,
        outerTextNewline,
        preFragOrderSafe,
      };
    }, OVERSIZED_PNG_B64);

    assert.equal(res.variadicRepeatedNode, true, "desktop sandbox must block repeated-Text-node variadic CSS stitching");
    assert.equal(res.variadicFragDedup, true, "desktop sandbox must block DocumentFragment + repeated-child CSS stitching");
    assert.equal(res.innerTextNewline, true, "desktop sandbox must block innerText CR/LF -> <br> CSS bypass");
    assert.equal(res.outerTextNewline, true, "desktop sandbox must block outerText CR/LF -> <br> CSS bypass");
    assert.equal(res.preFragOrderSafe, true, "benign pre-fragment node move must succeed");
  } finally {
    await browser.close();
  }
});
