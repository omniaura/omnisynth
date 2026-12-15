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
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "VariableDeclaration") {
      for (let name = node.firstChild; name; name = name.nextSibling) {
        if (name.name !== "VariableDefinition" || code.slice(name.from, name.to) !== "BPM") continue;
        const value = name.nextSibling?.nextSibling;
        if (value?.name === "Number") return readNumber(value.from, value.to);
      }
    }
    const call = node.name === "ExpressionStatement" ? node.firstChild : null;
    const callee = call?.firstChild;
    const argument = callee?.nextSibling?.getChild("BinaryExpression");
    if (call?.name === "CallExpression" && callee?.name === "VariableName" &&
        /^setcpm$/i.test(code.slice(callee.from, callee.to)) && argument?.firstChild?.name === "Number" &&
        argument.getChild("ArithOp") && code.slice(argument.firstChild.to, argument.lastChild?.from).trim() === "/") {
      return readNumber(argument.firstChild.from, argument.firstChild.to);
    }
  }
}

export function beatsPerCycle(code: string, cps: number): number {
  const bpm = declaredBpm(code);
  const beats = bpm === undefined ? DEFAULT_BEATS_PER_CYCLE : bpm / (60 * cps);
  return Number.isFinite(beats) && beats >= 0.5 && beats <= 32 ? beats : DEFAULT_BEATS_PER_CYCLE;
}
