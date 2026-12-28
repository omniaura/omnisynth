import { renderStudio, type StudioName, type StudioTake } from "./studio-sounds";

export interface StudioJob { id: number; name: StudioName; take: StudioTake; rate: number }

const scope = self as unknown as { onmessage: ((event: MessageEvent<StudioJob>) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void };

scope.onmessage = ({ data: { id, name, take, rate } }) => {
  try {
    const sound = renderStudio(name, take, rate);
    scope.postMessage({ id, sound }, [sound.left.buffer, sound.right.buffer]);
  } catch (error) {
    scope.postMessage({ id, error: (error as Error).message }, []);
  }
};
