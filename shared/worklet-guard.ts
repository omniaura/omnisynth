/**
 * Primordial-safe, self-contained Worklet (`Worklet.prototype.addModule` /
 * `AudioWorklet.prototype.addModule`) isolation guard shared by
 * `shared/frame-sandbox.ts` (desktop Strudel/Hydra frames and CLI render page)
 * and `cli/browser.ts` (Playwright/Electron `initScript`).
 *
 * Both `createWorkletSpecifierExtractor` and `installWorkletAddModuleGuard` are
 * intentionally closure-free so `cli/browser.ts` can serialize them directly
 * into the host `initScript` without duplicating any guard logic.
 */

export const MAX_WORKLET_MODULE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKLET_MODULES = 256;
export const MAX_CONCURRENT_WORKLET_LOADS = 16;

/**
 * Prelude imported as the first static ES module dependency of every Worklet
 * (`AudioWorkletGlobalScope`) so untrusted worklet code — including hoisted
 * static `import` graphs — cannot regain `WebAssembly` or `SharedArrayBuffer`.
 */
export const WORKLET_LOCKDOWN_PRELUDE =
  '(()=>{const d=Object.defineProperty;for(const k of ["WebAssembly","SharedArrayBuffer"]){try{d(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}})();';

export interface WorkletGuardOptions {
  label?: string;
  prelude?: string;
  maxBytes?: number;
  maxModules?: number;
  maxConcurrent?: number;
}

export type WorkletSpecifierExtractor = (source: string) => string[];

/**
 * Build a primordial-safe lexical ES-module static import/re-export specifier
 * extractor. Handles comments, single/double-quoted strings with JS escapes,
 * nested template literals, regex literals vs division (tracking block vs
 * object-literal braces and control-flow parens), side-effect/binding/defer/
 * source imports, `export *` / `export { ... } from`, and `import.meta`.
 * Fails closed on dynamic `import(...)`, unterminated literals, or malformed
 * static import/re-export declarations.
 */
export function createWorkletSpecifierExtractor(): WorkletSpecifierExtractor {
  const _Error = Error;
  const _ObjectCreate = Object.create;
  const _ReflectApply = Reflect.apply;
  const _parseInt = Number.parseInt;
  const _isNaN = Number.isNaN;
  const _fromCharCode = String.fromCharCode;
  const _fromCodePoint = String.fromCodePoint;
  const _charCodeAt = String.prototype.charCodeAt;
  const _slice = String.prototype.slice;

  const isIdentStart = (c: number): boolean =>
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36 ||
    c >= 128;

  const isIdentPart = (c: number): boolean =>
    isIdentStart(c) || (c >= 48 && c <= 57);

  const isHex = (c: number): boolean =>
    (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

  const isWs = (c: number): boolean =>
    c === 32 ||
    c === 9 ||
    c === 10 ||
    c === 13 ||
    c === 11 ||
    c === 12 ||
    c === 160 ||
    c === 0xfeff ||
    c === 0x2028 ||
    c === 0x2029;

  const isLineTerm = (c: number): boolean =>
    c === 10 || c === 13 || c === 0x2028 || c === 0x2029;

  const EXPR_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of [
    "return",
    "throw",
    "case",
    "delete",
    "void",
    "typeof",
    "in",
    "instanceof",
    "new",
    "of",
    "await",
    "yield",
    "do",
    "else",
  ]) {
    EXPR_KEYWORDS[kw] = true;
  }

  const OBJ_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of [
    "return",
    "throw",
    "case",
    "delete",
    "void",
    "typeof",
    "in",
    "instanceof",
    "new",
    "of",
    "await",
    "yield",
  ]) {
    OBJ_KEYWORDS[kw] = true;
  }

  const CONTROL_PAREN_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of ["if", "while", "for", "with"]) {
    CONTROL_PAREN_KEYWORDS[kw] = true;
  }

  const BLOCK_AFTER_PAREN_KEYWORDS = _ObjectCreate(null) as Record<string, true>;
  for (const kw of ["if", "while", "for", "with", "catch", "switch"]) {
    BLOCK_AFTER_PAREN_KEYWORDS[kw] = true;
  }

  const EXPR_PUNCT = _ObjectCreate(null) as Record<string, true>;
  for (const p of [
    "(",
    "[",
    "{",
    ",",
    ";",
    ":",
    "?",
    "=",
    "!",
    "~",
    "&",
    "|",
    "^",
    "+",
    "-",
    "*",
    "/",
    "%",
    "<",
    ">",
    "=>",
  ]) {
    EXPR_PUNCT[p] = true;
  }

  const OBJ_PUNCT = _ObjectCreate(null) as Record<string, true>;
  for (const p of [
    "(",
    "[",
    ",",
    ":",
    "?",
    "=",
    "!",
    "~",
    "&",
    "|",
    "^",
    "+",
    "-",
    "*",
    "/",
    "%",
    "<",
    ">",
  ]) {
    OBJ_PUNCT[p] = true;
  }

  return function extractWorkletModuleSpecifiers(source: string): string[] {
    const len = source.length;
    const ch = (idx: number): number => _ReflectApply(_charCodeAt, source, [idx]);
    const sub = (a: number, b: number): string => _ReflectApply(_slice, source, [a, b]);

    type Tok = { kind: "ident" | "string" | "punct" | "other"; value: string; depth: number };
    const tokens: Tok[] = [];
    let tokCount = 0;

    // Brace stack entries: "block" | "expr" | "template"
    const braceStack: Record<number, string> = _ObjectCreate(null);
    let braceLen = 0;
    // Paren stack entries: "control" | "block-header" | "expr"
    const parenStack: Record<number, string> = _ObjectCreate(null);
    let parenLen = 0;
    let bracketDepth = 0;
    let exprAllowed = true;
    let prevKind: "none" | "ident" | "string" | "punct" | "other" = "none";
    let prevValue = "";

    let i = 0;
    // Skip leading shebang (`#!...`) if present.
    if (len >= 2 && ch(0) === 35 && ch(1) === 33) {
      i = 2;
      while (i < len && !isLineTerm(ch(i))) i++;
    }

    const pushTok = (kind: Tok["kind"], value: string, depth: number) => {
      const t = _ObjectCreate(null) as Tok;
      t.kind = kind;
      t.value = value;
      t.depth = depth;
      tokens[tokCount++] = t;
    };

    const readString = (quote: number): string => {
      i++; // consume opening quote
      let out = "";
      while (i < len) {
        const c = ch(i);
        if (c === quote) {
          i++;
          return out;
        }
        if (c === 10 || c === 13) {
          throw new _Error("Unterminated string literal in worklet module.");
        }
        if (c === 92) {
          i++;
          if (i >= len) throw new _Error("Unterminated escape sequence in worklet module.");
          const e = ch(i++);
          if (e === 13) {
            if (i < len && ch(i) === 10) i++;
          } else if (e === 10 || e === 0x2028 || e === 0x2029) {
            // line continuation
          } else if (e === 110) out += "\n";
          else if (e === 114) out += "\r";
          else if (e === 116) out += "\t";
          else if (e === 98) out += "\b";
          else if (e === 102) out += "\f";
          else if (e === 118) out += "\v";
          else if (e === 48) {
            if (i < len && ch(i) >= 48 && ch(i) <= 55) {
              throw new _Error("Legacy octal escape is not allowed in worklet module.");
            }
            out += "\0";
          } else if (e === 120) {
            if (i + 2 > len || !isHex(ch(i)) || !isHex(ch(i + 1))) {
              throw new _Error("Invalid hex escape in worklet module.");
            }
            out += _fromCharCode(_parseInt(sub(i, i + 2), 16));
            i += 2;
          } else if (e === 117) {
            if (i < len && ch(i) === 123) {
              i++;
              const start = i;
              while (i < len && ch(i) !== 125) {
                if (!isHex(ch(i))) throw new _Error("Invalid unicode escape in worklet module.");
                i++;
              }
              if (i >= len || i === start) throw new _Error("Invalid unicode escape in worklet module.");
              const cp = _parseInt(sub(start, i), 16);
              i++;
              if (_isNaN(cp) || cp > 0x10ffff) throw new _Error("Invalid unicode code point in worklet module.");
              out += _fromCodePoint(cp);
            } else {
              if (i + 4 > len || !isHex(ch(i)) || !isHex(ch(i + 1)) || !isHex(ch(i + 2)) || !isHex(ch(i + 3))) {
                throw new _Error("Invalid unicode escape in worklet module.");
              }
              out += _fromCharCode(_parseInt(sub(i, i + 4), 16));
              i += 4;
            }
          } else {
            out += _fromCharCode(e);
          }
        } else {
          out += _fromCharCode(c);
          i++;
        }
      }
      throw new _Error("Unterminated string literal in worklet module.");
    };

    const scanTemplateSegment = (): void => {
      while (i < len) {
        const c = ch(i);
        if (c === 96) {
          i++;
          exprAllowed = false;
          prevKind = "other";
          prevValue = "`";
          return;
        }
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === 36 && i + 1 < len && ch(i + 1) === 123) {
          i += 2;
          braceStack[braceLen++] = "template";
          exprAllowed = true;
          prevKind = "punct";
          prevValue = "${";
          return;
        }
        i++;
      }
      throw new _Error("Unterminated template literal in worklet module.");
    };

    while (i < len) {
      const c = ch(i);
      if (isWs(c)) {
        i++;
        continue;
      }
      // Single-line comment
      if (c === 47 && i + 1 < len && ch(i + 1) === 47) {
        i += 2;
        while (i < len && !isLineTerm(ch(i))) i++;
        continue;
      }
      // Multi-line comment
      if (c === 47 && i + 1 < len && ch(i + 1) === 42) {
        i += 2;
        let closed = false;
        while (i + 1 < len) {
          if (ch(i) === 42 && ch(i + 1) === 47) {
            i += 2;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) throw new _Error("Unterminated block comment in worklet module.");
        continue;
      }

      const curDepth = braceLen + parenLen + bracketDepth;

      // Regex literal vs division operator
      if (c === 47 && exprAllowed) {
        i++;
        let inClass = false;
        let closed = false;
        while (i < len) {
          const rc = ch(i);
          if (isLineTerm(rc)) break;
          if (rc === 92) {
            i += 2;
            continue;
          }
          if (rc === 91) inClass = true;
          else if (rc === 93) inClass = false;
          else if (rc === 47 && !inClass) {
            i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) throw new _Error("Unterminated regular expression literal in worklet module.");
        while (i < len && isIdentPart(ch(i))) i++;
        pushTok("other", "/re/", curDepth);
        exprAllowed = false;
        prevKind = "other";
        prevValue = "/re/";
        continue;
      }

      // String literal
      if (c === 34 || c === 39) {
        const strVal = readString(c);
        pushTok("string", strVal, curDepth);
        exprAllowed = false;
        prevKind = "string";
        prevValue = strVal;
        continue;
      }

      // Template literal
      if (c === 96) {
        i++;
        pushTok("other", "`", curDepth);
        scanTemplateSegment();
        continue;
      }

      // Numeric literal
      if ((c >= 48 && c <= 57) || (c === 46 && i + 1 < len && ch(i + 1) >= 48 && ch(i + 1) <= 57)) {
        i++;
        while (i < len) {
          const nc = ch(i);
          if ((nc === 101 || nc === 69) && i + 1 < len && (ch(i + 1) === 43 || ch(i + 1) === 45)) {
            i += 2;
            continue;
          }
          if (isIdentPart(nc) || nc === 46) {
            i++;
            continue;
          }
          break;
        }
        pushTok("other", "0", curDepth);
        exprAllowed = false;
        prevKind = "other";
        prevValue = "0";
        continue;
      }

      // Identifier or keyword
      if (isIdentStart(c) || (c === 92 && i + 1 < len && ch(i + 1) === 117)) {
        const start = i;
        while (i < len) {
          const ic = ch(i);
          if (isIdentPart(ic)) {
            i++;
          } else if (ic === 92 && i + 1 < len && ch(i + 1) === 117) {
            i += 2;
            if (i < len && ch(i) === 123) {
              while (i < len && ch(i) !== 125) i++;
              if (i < len) i++;
            } else {
              i += 4;
            }
          } else {
            break;
          }
        }
        const word = sub(start, i);
        pushTok("ident", word, curDepth);
        exprAllowed = prevValue !== "." && Boolean(EXPR_KEYWORDS[word]);
        prevKind = "ident";
        prevValue = word;
        continue;
      }

      // Braces
      if (c === 123) {
        pushTok("punct", "{", curDepth);
        const inObj = braceLen > 0 && braceStack[braceLen - 1] === "expr";
        const colonIsObj = prevValue === ":" && (inObj || parenLen > 0 || bracketDepth > 0);
        const isObjBrace =
          (prevKind === "punct" &&
            (prevValue === "${" || (prevValue === ":" ? colonIsObj : Boolean(OBJ_PUNCT[prevValue])))) ||
          (prevKind === "ident" && Boolean(OBJ_KEYWORDS[prevValue]));
        braceStack[braceLen++] = isObjBrace ? "expr" : "block";
        i++;
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "{";
        continue;
      }
      if (c === 125) {
        i++;
        const closedKind = braceLen > 0 ? braceStack[--braceLen] : "block";
        if (closedKind === "template") {
          scanTemplateSegment();
          continue;
        }
        pushTok("punct", "}", braceLen + parenLen + bracketDepth);
        exprAllowed = closedKind === "block";
        prevKind = "punct";
        prevValue = "}";
        continue;
      }

      // Parens
      if (c === 40) {
        pushTok("punct", "(", curDepth);
        let pKind = "expr";
        if (prevKind === "ident") {
          if (CONTROL_PAREN_KEYWORDS[prevValue]) pKind = "control";
          else if (BLOCK_AFTER_PAREN_KEYWORDS[prevValue]) pKind = "block-header";
        }
        parenStack[parenLen++] = pKind;
        i++;
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "(";
        continue;
      }
      if (c === 41) {
        i++;
        const closedParen = parenLen > 0 ? parenStack[--parenLen] : "expr";
        pushTok("punct", ")", braceLen + parenLen + bracketDepth);
        exprAllowed = closedParen === "control";
        prevKind = "punct";
        prevValue = ")";
        continue;
      }

      // Brackets
      if (c === 91) {
        pushTok("punct", "[", curDepth);
        bracketDepth++;
        i++;
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "[";
        continue;
      }
      if (c === 93) {
        if (bracketDepth > 0) bracketDepth--;
        i++;
        pushTok("punct", "]", braceLen + parenLen + bracketDepth);
        exprAllowed = false;
        prevKind = "punct";
        prevValue = "]";
        continue;
      }

      // Multi-char operators relevant to exprAllowed / punctuation
      if (c === 61 && i + 1 < len && ch(i + 1) === 62) {
        i += 2;
        pushTok("punct", "=>", curDepth);
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "=>";
        continue;
      }
      if ((c === 43 && i + 1 < len && ch(i + 1) === 43) || (c === 45 && i + 1 < len && ch(i + 1) === 45)) {
        const op = c === 43 ? "++" : "--";
        i += 2;
        pushTok("punct", op, curDepth);
        // Preserve exprAllowed (prefix ++/-- leaves exprAllowed true; postfix leaves it false).
        prevKind = "punct";
        prevValue = op;
        continue;
      }
      if (c === 46 && i + 2 < len && ch(i + 1) === 46 && ch(i + 2) === 46) {
        i += 3;
        pushTok("punct", "...", curDepth);
        exprAllowed = true;
        prevKind = "punct";
        prevValue = "...";
        continue;
      }
      if (c === 63 && i + 1 < len && ch(i + 1) === 46 && !(i + 2 < len && ch(i + 2) >= 48 && ch(i + 2) <= 57)) {
        i += 2;
        pushTok("punct", "?.", curDepth);
        exprAllowed = false;
        prevKind = "punct";
        prevValue = ".";
        continue;
      }

      const p = _fromCharCode(c);
      i++;
      pushTok("punct", p, curDepth);
      exprAllowed = Boolean(EXPR_PUNCT[p]);
      prevKind = "punct";
      prevValue = p;
    }

    // Walk token stream for static import / re-export declarations and dynamic import().
    const specifiers: string[] = [];
    let specCount = 0;

    const skipBalancedBraces = (idx: number): number => {
      if (idx >= tokCount || tokens[idx].kind !== "punct" || tokens[idx].value !== "{") return idx;
      let d = 1;
      let k = idx + 1;
      while (k < tokCount && d > 0) {
        if (tokens[k].kind === "punct") {
          if (tokens[k].value === "{") d++;
          else if (tokens[k].value === "}") d--;
        }
        k++;
      }
      if (d !== 0) throw new _Error("Malformed brace block in worklet module declaration.");
      return k;
    };

    for (let t = 0; t < tokCount; t++) {
      const tok = tokens[t];
      const prev = t > 0 ? tokens[t - 1] : null;
      const isPropAccess = prev !== null && prev.kind === "punct" && (prev.value === "." || prev.value === "?.");

      // Block dynamic `import(...)` at any depth (not property access).
      if (
        tok.kind === "ident" &&
        tok.value === "import" &&
        !isPropAccess &&
        t + 1 < tokCount &&
        tokens[t + 1].kind === "punct" &&
        tokens[t + 1].value === "("
      ) {
        throw new _Error("Dynamic import() is disabled in worklet modules.");
      }

      if (tok.depth !== 0 || isPropAccess || tok.kind !== "ident") continue;

      if (tok.value === "import") {
        if (t + 1 >= tokCount) throw new _Error("Malformed import declaration in worklet module.");
        const next = tokens[t + 1];
        if (next.kind === "punct" && next.value === ".") {
          // import.meta
          continue;
        }
        if (next.kind === "string") {
          specifiers[specCount++] = next.value;
          t += 1;
          continue;
        }
        // Static import clause (`import x from "s"`, `import from from "s"`, `import { ... } from "s"`, `import * as ns from "s"`, `import defer/source ...`).
        let k = t + 1;
        let found = false;
        while (k < tokCount) {
          const cur = tokens[k];
          if (cur.kind === "punct" && cur.value === "{") {
            k = skipBalancedBraces(k);
            continue;
          }
          if (cur.kind === "punct" && cur.value === ";") break;
          if (cur.kind === "ident" && cur.value === "from" && k + 1 < tokCount && tokens[k + 1].kind === "string") {
            specifiers[specCount++] = tokens[k + 1].value;
            t = k + 1;
            found = true;
            break;
          }
          k++;
        }
        if (!found) {
          throw new _Error("Unsupported or malformed import declaration in worklet module.");
        }
      } else if (tok.value === "export") {
        if (t + 1 >= tokCount) continue;
        const next = tokens[t + 1];
        if (next.kind === "punct" && next.value === "*") {
          // `export * from "s"` or `export * as ns from "s"` or `export * as "ns" from "s"`
          let k = t + 2;
          let found = false;
          while (k < tokCount) {
            const cur = tokens[k];
            if (cur.kind === "punct" && cur.value === ";") break;
            if (cur.kind === "ident" && cur.value === "from" && k + 1 < tokCount && tokens[k + 1].kind === "string") {
              specifiers[specCount++] = tokens[k + 1].value;
              t = k + 1;
              found = true;
              break;
            }
            k++;
          }
          if (!found) {
            throw new _Error("Unsupported or malformed export-star declaration in worklet module.");
          }
        } else if (next.kind === "punct" && next.value === "{") {
          const after = skipBalancedBraces(t + 1);
          if (after < tokCount && tokens[after].kind === "ident" && tokens[after].value === "from") {
            if (after + 1 >= tokCount || tokens[after + 1].kind !== "string") {
              throw new _Error("Malformed export-from declaration in worklet module.");
            }
            specifiers[specCount++] = tokens[after + 1].value;
            t = after + 1;
          }
        }
      }
    }

    return specifiers;
  };
}

export const extractWorkletModuleSpecifiers: WorkletSpecifierExtractor = createWorkletSpecifierExtractor();

/**
 * Install the hardened, non-configurable `Worklet.prototype.addModule` +
 * `AudioWorklet.prototype.addModule` wrapper. Validates every transitive static
 * ES module dependency against origin/scheme/credentials/redirect/size/count
 * caps before native execution, preserves native relative-URL resolution and
 * `import.meta.url` for URL-based modules via a two-import shim, and guarantees
 * `opts.prelude` evaluates before any worklet module or static dependency.
 */
export function installWorkletAddModuleGuard(
  createExtractor: () => WorkletSpecifierExtractor,
  opts: WorkletGuardOptions = {},
): void {
  const _String = String;
  const _Number = Number;
  const _isFinite = Number.isFinite;
  const _Error = Error;
  const _TypeError = TypeError;
  const _JSONStringify = JSON.stringify;
  const _ObjectCreate = Object.create;
  const _ObjectDefineProperty = Object.defineProperty;
  const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const _ObjectGetPrototypeOf = Object.getPrototypeOf;
  const _ReflectApply = Reflect.apply;
  const _SymbolIterator = Symbol.iterator;
  const _Set = Set;
  const _SetHas = Set.prototype.has;
  const _SetAdd = Set.prototype.add;
  const _StringStartsWith = String.prototype.startsWith;
  const _URL = typeof URL === "function" ? URL : null;
  const _URLHrefGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "href")?.get : undefined;
  const _URLProtocolGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "protocol")?.get : undefined;
  const _URLOriginGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "origin")?.get : undefined;
  const _URLUsernameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "username")?.get : undefined;
  const _URLPasswordGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "password")?.get : undefined;
  const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : null;
  const _Blob = typeof Blob === "function" ? Blob : null;
  const _TextDecoder = typeof TextDecoder === "function" ? TextDecoder : null;
  const _TextDecoderDecode = _TextDecoder ? _ObjectGetOwnPropertyDescriptor(_TextDecoder.prototype, "decode")?.value : undefined;
  const _createObjectURL =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL.bind(URL) : null;
  const _revokeObjectURL =
    typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
  const _ResponseOkGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "ok")?.get : undefined;
  const _ResponseStatusGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "status")?.get : undefined;
  const _ResponseHeadersGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "headers")?.get : undefined;
  const _ResponseBodyGet =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "body")?.get : undefined;
  const _ResponseArrayBuffer =
    typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "arrayBuffer")?.value : undefined;
  const _HeadersGet =
    typeof Headers !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Headers.prototype, "get")?.value : undefined;
  const _ReadableStreamGetReader =
    typeof ReadableStream !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ReadableStream.prototype, "getReader")?.value : undefined;
  const _ReaderRead =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "read")?.value
      : undefined;
  const _ReaderCancel =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "cancel")?.value
      : undefined;
  const _ReaderReleaseLock =
    typeof ReadableStreamDefaultReader !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "releaseLock")?.value
      : undefined;
  const _abByteLengthGet =
    typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
  const _u8ByteLengthGet =
    typeof Uint8Array !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), "byteLength")?.get
      : undefined;

  const workletProto =
    typeof (globalThis as { Worklet?: { prototype?: object } }).Worklet === "function"
      ? (globalThis as unknown as { Worklet: { prototype: object } }).Worklet.prototype
      : undefined;
  const audioWorkletProto = typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;
  const primaryWorkletProto = workletProto ?? audioWorkletProto;
  if (!primaryWorkletProto) return;

  const addDesc =
    _ObjectGetOwnPropertyDescriptor(primaryWorkletProto, "addModule") ??
    (audioWorkletProto ? _ObjectGetOwnPropertyDescriptor(audioWorkletProto, "addModule") : undefined);
  if (!addDesc || typeof addDesc.value !== "function" || addDesc.configurable === false) return;

  const origAdd = addDesc.value as (url: string, options?: WorkletOptions) => Promise<void>;
  const label = opts.label ?? "this sandboxed frame";
  const preludeSource =
    opts.prelude ??
    '(()=>{const d=Object.defineProperty;for(const k of ["WebAssembly","SharedArrayBuffer"]){try{d(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}})();';
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxModules = opts.maxModules ?? 256;
  const maxConcurrent = opts.maxConcurrent ?? 16;

  const extractSpecifiers = createExtractor();
  const pageHref = typeof location !== "undefined" && typeof location.href === "string" ? location.href : "";
  const pageOrigin = typeof location !== "undefined" && typeof location.origin === "string" ? location.origin : "";

  const _jsBlobOpts = _ObjectDefineProperty(_ObjectCreate(null), "type", {
    value: "text/javascript",
    enumerable: true,
    configurable: false,
    writable: false,
  }) as BlobPropertyBag;
  const _streamDecodeOpts = _ObjectDefineProperty(_ObjectCreate(null), "stream", {
    value: true,
    enumerable: true,
    configurable: false,
    writable: false,
  }) as TextDecodeOptions;

  const safeBlobSequence = (items: Record<number, BlobPart>, count: number): BlobPart[] => {
    const seq = _ObjectCreate(null) as Record<PropertyKey, unknown>;
    seq[_SymbolIterator] = function () {
      let idx = 0;
      const iter = _ObjectCreate(null) as { next: () => { value: BlobPart | undefined; done: boolean } };
      iter.next = () => {
        const res = _ObjectCreate(null) as { value: BlobPart | undefined; done: boolean };
        if (idx < count) {
          res.value = items[idx++];
          res.done = false;
        } else {
          res.value = undefined;
          res.done = true;
        }
        return res;
      };
      return iter;
    };
    return seq as unknown as BlobPart[];
  };

  type ParsedWorkletUrl = { href: string; protocol: string; origin: string; username: string; password: string };
  const inspectUrl = (u: URL): ParsedWorkletUrl => {
    const out = _ObjectCreate(null) as ParsedWorkletUrl;
    out.href = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, u, [])) : u.href;
    out.protocol = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, u, [])) : u.protocol;
    out.origin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, u, [])) : u.origin;
    out.username = _URLUsernameGet ? _String(_ReflectApply(_URLUsernameGet, u, [])) : u.username;
    out.password = _URLPasswordGet ? _String(_ReflectApply(_URLPasswordGet, u, [])) : u.password;
    return out;
  };

  const isAllowedUrl = (info: ParsedWorkletUrl): boolean => {
    if (info.protocol === "data:") return true;
    if (info.protocol === "blob:") {
      return pageOrigin === "" || info.origin === pageOrigin;
    }
    return (
      (info.protocol === "http:" || info.protocol === "https:") &&
      !info.username &&
      !info.password &&
      pageOrigin !== "" &&
      pageOrigin !== "null" &&
      info.origin === pageOrigin
    );
  };

  const resolveDependencyUrl = (spec: string, base: ParsedWorkletUrl): ParsedWorkletUrl => {
    if (!_URL) throw new _Error(`Worklet loading is unavailable in ${label}.`);
    const isRelative =
      _ReflectApply(_StringStartsWith, spec, ["./"]) ||
      _ReflectApply(_StringStartsWith, spec, ["../"]) ||
      _ReflectApply(_StringStartsWith, spec, ["/"]);
    let dep: URL;
    if (isRelative) {
      if (base.protocol !== "http:" && base.protocol !== "https:") {
        throw new _Error(`Relative worklet import "${spec}" is not valid for ${base.protocol} modules in ${label}.`);
      }
      try {
        dep = new _URL(spec, base.href);
      } catch {
        throw new _Error(`Invalid relative worklet import "${spec}" in ${label}.`);
      }
    } else {
      // Bare specifiers (neither relative nor absolute URL) are rejected fail-closed.
      try {
        dep = new _URL(spec);
      } catch {
        throw new _Error(`Unsupported bare worklet import specifier "${spec}" in ${label}.`);
      }
    }
    const info = inspectUrl(dep);
    if (info.protocol === "data:") {
      throw new _Error(`data: worklet module dependencies are blocked in ${label}.`);
    }
    if (!isAllowedUrl(info)) {
      throw new _Error(`Worklet module dependency origin/scheme is blocked in ${label}.`);
    }
    return info;
  };

  let loadedWorklets = 0;
  let activeWorkletLoads = 0;

  const guardedAddModule = async function (this: unknown, url: unknown, options?: WorkletOptions): Promise<void> {
    const urlStr = _String(url);
    if (!_URL || !_fetch || !_Blob || !_TextDecoder || !_TextDecoderDecode || !_createObjectURL || !_revokeObjectURL) {
      throw new _Error(`Worklet loading is unavailable in ${label}.`);
    }
    let parsedEntry: URL;
    try {
      parsedEntry = pageHref ? new _URL(urlStr, pageHref) : new _URL(urlStr);
    } catch {
      throw new _Error(`Invalid worklet module URL in ${label}.`);
    }
    const entry = inspectUrl(parsedEntry);
    if (!isAllowedUrl(entry)) {
      throw new _Error(`Worklet module origin/scheme is blocked in ${label}.`);
    }
    // Validate & capture WorkletOptions.credentials once so source fetches match native behavior.
    const fetchOpts = _ObjectCreate(null) as RequestInit;
    _ObjectDefineProperty(fetchOpts, "redirect", { value: "error", enumerable: true });
    let forwardOptions: WorkletOptions | undefined = undefined;
    if (options !== undefined && options !== null) {
      const rawCreds = (options as WorkletOptions).credentials;
      if (rawCreds !== undefined) {
        const credsStr = _String(rawCreds);
        if (credsStr !== "omit" && credsStr !== "same-origin" && credsStr !== "include") {
          throw new _TypeError(`Invalid WorkletOptions.credentials "${credsStr}" in ${label}.`);
        }
        _ObjectDefineProperty(fetchOpts, "credentials", { value: credsStr, enumerable: true });
        forwardOptions = _ObjectCreate(null) as WorkletOptions;
        _ObjectDefineProperty(forwardOptions, "credentials", { value: credsStr, enumerable: true });
      }
    }
    if (activeWorkletLoads >= maxConcurrent) {
      throw new _Error(`Too many concurrent worklet loads in ${label}.`);
    }
    if (loadedWorklets >= maxModules) {
      throw new _Error(`Worklet module limit (${maxModules}) exceeded in ${label}.`);
    }

    activeWorkletLoads++;
    let reservedModules = 0;
    let committed = false;
    let preludeUrl: string | null = null;
    let patchedUrl: string | null = null;

    try {
      // Walk and validate the entire transitive static ES module dependency graph before native execution.
      const visited = new _Set<string>();
      const queue: Record<number, ParsedWorkletUrl> = _ObjectCreate(null);
      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = entry;

      let totalBytes = 0;
      let entryChunks: Record<number, BlobPart> | null = null;
      let entryChunkCount = 0;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        if (_ReflectApply(_SetHas, visited, [cur.href])) continue;
        _ReflectApply(_SetAdd, visited, [cur.href]);

        if (loadedWorklets >= maxModules) {
          throw new _Error(`Worklet module limit (${maxModules}) exceeded in ${label}.`);
        }
        loadedWorklets++;
        reservedModules++;

        const res = await _fetch(cur.href, fetchOpts);
        const ok = _ResponseOkGet ? Boolean(_ReflectApply(_ResponseOkGet, res, [])) : res.ok;
        const status = _ResponseStatusGet ? _Number(_ReflectApply(_ResponseStatusGet, res, [])) : res.status;
        if (!ok) throw new _Error(`Worklet fetch failed (HTTP ${status}) in ${label}.`);

        const hdrs = _ResponseHeadersGet ? (_ReflectApply(_ResponseHeadersGet, res, []) as Headers) : res.headers;
        const clRaw = hdrs && _HeadersGet ? _ReflectApply(_HeadersGet, hdrs, ["content-length"]) : null;
        const declaredLen = clRaw != null ? _Number(clRaw) : NaN;
        if (_isFinite(declaredLen) && totalBytes + declaredLen > maxBytes) {
          throw new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`);
        }

        const captureEntryBytes = cur.href === entry.href && entry.protocol === "data:";
        const localChunks = captureEntryBytes ? (_ObjectCreate(null) as Record<number, BlobPart>) : null;
        let localCount = 0;
        const decoder = new _TextDecoder("utf-8");
        let sourceText = "";

        const body = _ResponseBodyGet ? (_ReflectApply(_ResponseBodyGet, res, []) as ReadableStream<Uint8Array> | null) : res.body;
        if (body && _ReadableStreamGetReader && _ReaderRead) {
          const reader = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
          try {
            for (;;) {
              const step = (await _ReflectApply(_ReaderRead, reader, [])) as { done: boolean; value?: Uint8Array };
              if (step.done) break;
              const val = step.value;
              const len = val && _u8ByteLengthGet ? _Number(_ReflectApply(_u8ByteLengthGet, val, [])) : (val?.byteLength ?? 0);
              totalBytes += len;
              if (totalBytes > maxBytes) {
                try {
                  if (_ReaderCancel) await _ReflectApply(_ReaderCancel, reader, []);
                } catch {
                  /* ignore */
                }
                throw new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`);
              }
              if (val) {
                sourceText += _String(_ReflectApply(_TextDecoderDecode, decoder, [val, _streamDecodeOpts]));
                if (localChunks) localChunks[localCount++] = val as unknown as BlobPart;
              }
            }
            sourceText += _String(_ReflectApply(_TextDecoderDecode, decoder, []));
          } finally {
            try {
              if (_ReaderReleaseLock) _ReflectApply(_ReaderReleaseLock, reader, []);
            } catch {
              /* ignore */
            }
          }
        } else if (_ResponseArrayBuffer) {
          const ab = (await _ReflectApply(_ResponseArrayBuffer, res, [])) as ArrayBuffer;
          const len = _abByteLengthGet ? _Number(_ReflectApply(_abByteLengthGet, ab, [])) : ab.byteLength;
          totalBytes += len;
          if (totalBytes > maxBytes) {
            throw new _Error(`Worklet module graph exceeds maximum size (${maxBytes} bytes) in ${label}.`);
          }
          sourceText = _String(_ReflectApply(_TextDecoderDecode, decoder, [ab]));
          if (localChunks) localChunks[localCount++] = ab;
        }

        if (captureEntryBytes) {
          entryChunks = localChunks;
          entryChunkCount = localCount;
        }

        const deps = extractSpecifiers(sourceText);
        for (let d = 0; d < deps.length; d++) {
          const depInfo = resolveDependencyUrl(deps[d], cur);
          if (!_ReflectApply(_SetHas, visited, [depInfo.href])) {
            queue[qTail++] = depInfo;
          }
        }
      }

      const preludeParts = _ObjectCreate(null) as Record<number, BlobPart>;
      preludeParts[0] = preludeSource;
      preludeUrl = _createObjectURL(new _Blob(safeBlobSequence(preludeParts, 1), _jsBlobOpts));

      const wrappedParts = _ObjectCreate(null) as Record<number, BlobPart>;
      let wrappedCount = 0;
      if (entry.protocol === "data:" && entryChunks) {
        // `data:` URLs cannot have relative imports and are disallowed as native `import` targets under
        // strict `script-src 'self' blob:` CSP; wrap their validated bytes behind the lockdown prelude.
        wrappedParts[wrappedCount++] = `import ${_JSONStringify(preludeUrl)};\n`;
        for (let i = 0; i < entryChunkCount; i++) wrappedParts[wrappedCount++] = entryChunks[i];
      } else {
        // Two-import shim evaluates `preludeUrl` strictly before `entry.href` (and all transitive imports)
        // while preserving `entry.href` as the real module base for relative imports and `import.meta.url`.
        wrappedParts[wrappedCount++] = `import ${_JSONStringify(preludeUrl)};\nimport ${_JSONStringify(entry.href)};\n`;
      }
      patchedUrl = _createObjectURL(new _Blob(safeBlobSequence(wrappedParts, wrappedCount), _jsBlobOpts));

      const result = await (forwardOptions === undefined
        ? _ReflectApply(origAdd, this, [patchedUrl])
        : _ReflectApply(origAdd, this, [patchedUrl, forwardOptions]));
      committed = true;
      return result;
    } finally {
      activeWorkletLoads--;
      if (!committed) loadedWorklets -= reservedModules;
      if (patchedUrl) _revokeObjectURL(patchedUrl);
      if (preludeUrl) _revokeObjectURL(preludeUrl);
    }
  };

  const lockAdd = (target: object | undefined) => {
    if (!target) return;
    const d = _ObjectGetOwnPropertyDescriptor(target, "addModule");
    if (d && d.configurable === false) return;
    _ObjectDefineProperty(target, "addModule", {
      configurable: false,
      writable: false,
      enumerable: d?.enumerable ?? true,
      value: guardedAddModule,
    });
  };
  lockAdd(workletProto);
  lockAdd(audioWorkletProto);
}
