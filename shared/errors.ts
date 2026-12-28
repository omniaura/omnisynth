/** The message of a caught value: code can throw strings and other non-Error values. */
export function errorMessage(error: unknown): string {
  // Electron wraps errors thrown in the main process; people should only see the message itself.
  // Browser errors can have a name and an empty message. A blank notice looks like nothing happened.
  if (error instanceof Error) return error.message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || error.name || "Something went wrong";
  if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
  return String(error);
}
