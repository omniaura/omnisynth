/** A link that is safe to open in a new tab: an ordinary web address with no sign-in inside it. */
export function webAddress(raw: string): string | null {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
