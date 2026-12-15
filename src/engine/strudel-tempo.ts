export const DEFAULT_BEATS_PER_CYCLE = 4;
const MAX_TEMPO_SCAN_CHARS = 32_000;
const MIN_DECLARED_BPM = 40;
const MAX_DECLARED_BPM = 300;

type Token =
  | { kind: "ident"; value: string }
  | { kind: "num"; value: string }
  | { kind: "punct"; value: string };

/**
 * Linear-time O(N) JS tokenizer for static tempo extraction.
 * Avoids running Lezer's GLR parser synchronously on untrusted 32 KB Strudel code
 * (where nested destructuring/assignment can trigger multi-second main-thread freezes).
 */
function tokenizeJs(code: string): Token[] {
  const tokens: Token[] = [];
  const len = code.length;
  let i = 0;
  const isIdentStart = (c: number) =>
    (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f || c === 0x24;
  const isIdentCont = (c: number) => isIdentStart(c) || (c >= 0x30 && c <= 0x39);
  const isDigit = (c: number) => c >= 0x30 && c <= 0x39;

  while (i < len) {
    const c = code.charCodeAt(i);
    // Whitespace
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x0b) {
      i++;
      continue;
    }
    // Comments
    if (c === 0x2f /* / */ && i + 1 < len) {
      const next = code.charCodeAt(i + 1);
      if (next === 0x2f /* // */) {
        i += 2;
        while (i < len && code.charCodeAt(i) !== 0x0a && code.charCodeAt(i) !== 0x0d) i++;
        continue;
      }
      if (next === 0x2a /* /* */) {
        i += 2;
        while (i + 1 < len && !(code.charCodeAt(i) === 0x2a && code.charCodeAt(i + 1) === 0x2f)) i++;
        i = i + 1 < len ? i + 2 : len;
        continue;
      }
    }
    // String & template literals
    if (c === 0x27 /* ' */ || c === 0x22 /* " */ || c === 0x60 /* ` */) {
      const quote = c;
      i++;
      while (i < len) {
        const sc = code.charCodeAt(i);
        if (sc === 0x5c /* \ */) {
          i += 2;
          continue;
        }
        i++;
        if (sc === quote) break;
      }
      tokens.push({ kind: "punct", value: "str" });
      continue;
    }
    // Identifiers
    if (isIdentStart(c)) {
      const start = i++;
      while (i < len && isIdentCont(code.charCodeAt(i))) i++;
      tokens.push({ kind: "ident", value: code.slice(start, i) });
      continue;
    }
    // Numbers
    if (isDigit(c)) {
      const start = i++;
      while (i < len && isDigit(code.charCodeAt(i))) i++;
      if (i < len && code.charCodeAt(i) === 0x2e /* . */ && i + 1 < len && isDigit(code.charCodeAt(i + 1))) {
        i++;
        while (i < len && isDigit(code.charCodeAt(i))) i++;
      }
      // Consume trailing exponent/ident suffix so malformed numbers don't split into valid ones.
      while (i < len && isIdentCont(code.charCodeAt(i))) i++;
      tokens.push({ kind: "num", value: code.slice(start, i) });
      continue;
    }
    // Single-char punctuation
    tokens.push({ kind: "punct", value: code[i++] });
  }
  return tokens;
}

function readBpmNumber(text: string): number | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isFinite(n) && n >= MIN_DECLARED_BPM && n <= MAX_DECLARED_BPM ? n : undefined;
}

export function declaredBpm(code: string): number | undefined {
  // A cycle has no intrinsic beat count in Strudel. Recognize the conventional
  // BPM constant and the documented setcpm(120/4) form without executing source.
  if (typeof code !== "string" || code.length === 0 || code.length > MAX_TEMPO_SCAN_CHARS) return undefined;
  if (!/\bsetcp[ms]\b/i.test(code)) return undefined;

  const tokens = tokenizeJs(code);
  let bpmConstant: number | undefined;
  let bpm: number | undefined;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === "punct") {
      if (tok.value === "{") braceDepth++;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === "(") parenDepth++;
      else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (tok.value === "[") bracketDepth++;
      else if (tok.value === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0) continue;

    // Top-level `const|let|var BPM = <number>` (supporting comma-separated declarators).
    if (tok.kind === "ident" && (tok.value === "const" || tok.value === "let" || tok.value === "var")) {
      let j = i + 1;
      let dParen = 0;
      let dBrace = 0;
      let dBracket = 0;
      let endedOnSemicolon = false;
      while (j < tokens.length) {
        const cur = tokens[j];
        if (dParen === 0 && dBrace === 0 && dBracket === 0) {
          if (cur.kind === "punct" && cur.value === ";") {
            endedOnSemicolon = true;
            break;
          }
          if (cur.kind === "ident" && (cur.value === "const" || cur.value === "let" || cur.value === "var")) {
            break;
          }
          if (
            cur.kind === "ident" &&
            cur.value === "BPM" &&
            tokens[j + 1]?.kind === "punct" &&
            tokens[j + 1].value === "="
          ) {
            const valTok = tokens[j + 2];
            const afterTok = tokens[j + 3];
            const followedByOp =
              afterTok?.kind === "punct" &&
              (afterTok.value === "+" ||
                afterTok.value === "-" ||
                afterTok.value === "*" ||
                afterTok.value === "/" ||
                afterTok.value === "%" ||
                afterTok.value === "?" ||
                afterTok.value === ".");
            bpmConstant = valTok?.kind === "num" && !followedByOp ? readBpmNumber(valTok.value) : undefined;
          }
          // Stop if another top-level statement keyword/call starts (ASI without semicolon)
          if (cur.kind === "ident" && /^setcp[ms]$/i.test(cur.value) && tokens[j + 1]?.kind === "punct" && tokens[j + 1].value === "(") {
            break;
          }
        }
        if (cur.kind === "punct") {
          if (cur.value === "(") dParen++;
          else if (cur.value === ")") dParen = Math.max(0, dParen - 1);
          else if (cur.value === "{") dBrace++;
          else if (cur.value === "}") dBrace = Math.max(0, dBrace - 1);
          else if (cur.value === "[") dBracket++;
          else if (cur.value === "]") dBracket = Math.max(0, dBracket - 1);
        }
        j++;
      }
      parenDepth += dParen;
      braceDepth += dBrace;
      bracketDepth += dBracket;
      i = endedOnSemicolon ? j : j - 1;
      continue;
    }

    // Top-level `setcpm(...)` / `setcps(...)` call (not a property access like `obj.setcpm(...)`).
    if (
      tok.kind === "ident" &&
      /^setcp[ms]$/i.test(tok.value) &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1].value === "(" &&
      !(i > 0 && tokens[i - 1].kind === "punct" && tokens[i - 1].value === ".")
    ) {
      // A later tempo call takes precedence even if its BPM is unknown.
      bpm = undefined;
      let j = i + 2;
      let d = 1;
      const argTokens: Token[] = [];
      let inFirstArg = true;
      while (j < tokens.length && d > 0) {
        const cur = tokens[j];
        if (cur.kind === "punct") {
          if (cur.value === "(") d++;
          else if (cur.value === ")") {
            d--;
            if (d === 0) break;
          } else if (cur.value === "," && d === 1) {
            inFirstArg = false;
          }
        }
        if (inFirstArg) argTokens.push(cur);
        j++;
      }
      i = j;
      if (argTokens.length === 0) continue;
      for (const at of argTokens) {
        if (at.kind === "ident" && at.value === "BPM") {
          bpm = bpmConstant;
          break;
        }
      }
      if (bpm !== undefined) continue;
      if (
        argTokens.length >= 3 &&
        argTokens[0].kind === "num" &&
        argTokens[1].kind === "punct" &&
        argTokens[1].value === "/"
      ) {
        bpm = readBpmNumber(argTokens[0].value);
      }
    }
  }
  return bpm;
}

export function beatsPerCycle(code: string, cps: number, knownBpm?: number): number {
  const bpm = knownBpm !== undefined ? knownBpm : declaredBpm(code);
  const beats = bpm === undefined ? DEFAULT_BEATS_PER_CYCLE : bpm / (60 * cps);
  return Number.isFinite(beats) && beats >= 0.5 && beats <= 32 ? beats : DEFAULT_BEATS_PER_CYCLE;
}
