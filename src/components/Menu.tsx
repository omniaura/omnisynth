import { onMount, Show, type JSX } from "solid-js";
import Icon from "./Icon";
import "./Menu.css";

const GAP = 6;
const EDGE = 8;

/**
 * A button that opens a small panel of actions or settings. The browser's popover
 * keeps it above scrolling panels and closes it on Escape or a click elsewhere.
 */
export default function Menu(props: { label: string; trigger: JSX.Element; children: JSX.Element; class?: string; align?: "start" | "end"; testid?: string }) {
  let button!: HTMLButtonElement;
  let panel!: HTMLDivElement;

  onMount(() => { button.popoverTargetElement = panel; });

  function place() {
    const from = button.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const left = props.align === "end" ? from.right - width : from.left;
    const below = from.bottom + GAP;
    const top = below + height > innerHeight - EDGE ? Math.max(EDGE, from.top - GAP - height) : below;
    panel.style.left = `${Math.max(EDGE, Math.min(left, innerWidth - width - EDGE))}px`;
    panel.style.top = `${top}px`;
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!(event.target instanceof HTMLButtonElement) && event.target !== panel) return; // Selects keep their own arrow keys.
    const items = [...panel.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled), .btn-ghost:not(:disabled)")];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? at + 1 : at < 0 ? -1 : at - 1;
    items.at(next % items.length)?.focus();
  }

  function onClick(event: MouseEvent) {
    if (!(event.target as Element).closest("button")) return;
    if (panel.matches(":popover-open")) panel.hidePopover();
    // After a mouse click, leave Space free to play and stop the song.
    if (event.detail > 0 && document.activeElement === button) button.blur();
  }

  return <>
    <button ref={button} class={props.class ?? "btn-icon"} aria-label={props.label} title={props.label} aria-haspopup="true" data-testid={props.testid}>{props.trigger}</button>
    <div ref={(element) => { panel = element; element.popover = "auto"; }} class="menu" role="group" aria-label={props.label} tabIndex={-1}
      onKeyDown={onKeyDown} onClick={onClick}
      on:toggle={(event: ToggleEvent) => { if (event.newState === "open") { place(); panel.focus(); } }}>
      {props.children}
    </div>
  </>;
}

export function MenuItem(props: { children: JSX.Element; onClick: () => void; keys?: string; checked?: boolean; disabled?: boolean; danger?: boolean; title?: string; testid?: string }) {
  return <button class="menu-item" classList={{ danger: props.danger }} disabled={props.disabled} title={props.title} aria-pressed={props.checked} onClick={() => props.onClick()} data-testid={props.testid}>
    <span>{props.children}</span>
    <Show when={props.checked}><Icon name="check" size={16} /></Show>
    <Show when={props.keys}><kbd aria-hidden="true">{props.keys}</kbd></Show>
  </button>;
}
