const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The shortcut that runs code, written the way this computer's keyboard shows it. */
export const EVALUATE_KEYS = mac ? "⌘↵" : "Ctrl+Enter";

/** A menu shortcut such as "S" or "Shift+O", written the same way. */
export const keys = (combination: string) => mac ? combination.replace("Shift+", "⇧").replace(/(.)$/, "⌘$1") : `Ctrl+${combination}`;
