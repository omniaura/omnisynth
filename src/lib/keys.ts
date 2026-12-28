/** The shortcut that runs code, written the way this computer's keyboard shows it. */
export const EVALUATE_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl+Enter";
