import { createSignal } from "solid-js";
import { createFeedbackTool } from "@heyditto/sdk";

export const [showFeedback, setShowFeedback] = createSignal(false);
export const feedback = createFeedbackTool("OmniSynth", () => setShowFeedback(true));
