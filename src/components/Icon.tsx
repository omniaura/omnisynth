import type { JSX } from "solid-js";

/** One stroke weight and size for every control in the studio. */
const PATHS = {
  play: () => <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke-linejoin="round" />,
  stop: () => <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
  undo: () => <path d="M8.5 5 4.5 9l4 4M5 9h9a5 5 0 0 1 0 10h-3" />,
  redo: () => <path d="m15.5 5 4 4-4 4M19 9h-9a5 5 0 0 0 0 10h3" />,
  chevron: () => <path d="m7 10 5 5 5-5" />,
  more: () => <><circle cx="6" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="18" cy="12" r="1" fill="currentColor" /></>,
  panel: () => <><rect x="4" y="5" width="16" height="14" rx="2.5" /><path d="M14.5 5v14" /></>,
  plus: () => <path d="M12 5v14M5 12h14" />,
  send: () => <path d="M12 19V5M6 11l6-6 6 6" />,
  check: () => <path d="m6 12.5 4 4 8-9" />,
} satisfies Record<string, () => JSX.Element>;

export default function Icon(props: { name: keyof typeof PATHS; size?: number }) {
  return <svg viewBox="0 0 24 24" width={props.size ?? 18} height={props.size ?? 18} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{PATHS[props.name]()}</svg>;
}
