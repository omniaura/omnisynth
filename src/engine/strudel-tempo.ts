import { javascriptLanguage } from "@codemirror/lang-javascript";

export const DEFAULT_BEATS_PER_CYCLE = 4;

export function declaredBpm(code: string): number | undefined {
  // A cycle has no intrinsic beat count in Strudel. Recognize the conventional
  // BPM constant and the documented setcpm(120/4) form without executing source.
  const tree = javascriptLanguage.parser.parse(code);
  const readNumber = (from: number, to: number) => {
    const text = code.slice(from, to);
    return /^\d+(?:\.\d+)?$/.test(text) && Number(text) > 0 ? Number(text) : undefined;
  };
  let bpmConstant: number | undefined;
  let bpm: number | undefined;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "VariableDeclaration") {
      for (let name = node.firstChild; name; name = name.nextSibling) {
        if (name.name !== "VariableDefinition" || code.slice(name.from, name.to) !== "BPM") continue;
        const value = name.nextSibling?.nextSibling;
        bpmConstant = value?.name === "Number" ? readNumber(value.from, value.to) : undefined;
      }
    }
    const call = node.name === "ExpressionStatement" ? node.firstChild : null;
    const callee = call?.firstChild;
    if (call?.name !== "CallExpression" || callee?.name !== "VariableName" ||
        !/^setcp[ms]$/i.test(code.slice(callee.from, callee.to))) continue;
    const argument = callee.nextSibling?.firstChild?.nextSibling;
    // A later tempo call takes precedence even if its BPM is unknown.
    bpm = undefined;
    if (!argument) continue;
    const cursor = argument.cursor();
    do {
      if (cursor.name === "VariableName" && code.slice(cursor.from, cursor.to) === "BPM") {
        bpm = bpmConstant;
        break;
      }
    } while (cursor.next() && cursor.from < argument.to);
    if (bpm !== undefined || argument.name !== "BinaryExpression") continue;
    const numerator = argument.firstChild;
    const operator = argument.getChild("ArithOp");
    if (numerator?.name === "Number" && operator && code.slice(operator.from, operator.to) === "/") {
      bpm = readNumber(numerator.from, numerator.to);
    }
  }
  return bpm;
}

export function beatsPerCycle(code: string, cps: number): number {
  const bpm = declaredBpm(code);
  const beats = bpm === undefined ? DEFAULT_BEATS_PER_CYCLE : bpm / (60 * cps);
  return Number.isFinite(beats) && beats >= 0.5 && beats <= 32 ? beats : DEFAULT_BEATS_PER_CYCLE;
}
