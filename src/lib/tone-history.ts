import { engine } from "../engine/engine";
import { projectHistory } from "./history";

export function editTone<T>(edit: () => T, group?: object): T {
  projectHistory.check();
  const before = engine.captureEditState();
  try { return edit(); }
  finally {
    const after = engine.captureEditState();
    projectHistory.record(before, after, (snapshot) => engine.restoreEditState(snapshot), before.length + after.length, group);
  }
}
