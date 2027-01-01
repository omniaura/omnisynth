import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyStudioClear, notifyStudioLeave, setStudioStorageGate } from "../lib/site";
import { strudel } from "./strudel";

type FakeListener = (event: MessageEvent) => void;

function installFakeDom() {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
  };
  const messageListeners = new Set<FakeListener>();
  const appended: Array<{
    title: string;
    src: string;
    allow: string;
    style: { cssText: string };
    attrs: Record<string, string>;
    removed: boolean;
    contentWindow: { postMessage: (msg: unknown, origin: string) => void; posted: unknown[] };
    sandbox: { add: (...tokens: string[]) => void; values: string[] };
    loadListeners: Set<() => void>;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    hasAttribute: (k: string) => boolean;
    addEventListener: (ev: string, fn: () => void) => void;
    removeEventListener: (ev: string, fn: () => void) => void;
    remove: () => void;
  }> = [];

  const fakeWindow = {
    omnisynth: {
      bridge: {
        info: async () => ({ port: 43123 }),
      },
    },
    addEventListener(ev: string, fn: FakeListener) {
      if (ev === "message") messageListeners.add(fn);
    },
    removeEventListener(ev: string, fn: FakeListener) {
      if (ev === "message") messageListeners.delete(fn);
    },
  };

  const fakeDocument = {
    createElement(tag: string) {
      assert.equal(tag, "iframe");
      const loadListeners = new Set<() => void>();
      const posted: unknown[] = [];
      const el = {
        title: "",
        src: "",
        allow: "",
        style: { cssText: "" },
        attrs: {} as Record<string, string>,
        removed: false,
        contentWindow: {
          posted,
          postMessage(msg: unknown) {
            posted.push(msg);
          },
        },
        sandbox: {
          values: [] as string[],
          add(...tokens: string[]) {
            this.values.push(...tokens);
          },
        },
        loadListeners,
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
        },
        removeAttribute(k: string) {
          delete this.attrs[k];
        },
        hasAttribute(k: string) {
          return Object.prototype.hasOwnProperty.call(this.attrs, k);
        },
        addEventListener(ev: string, fn: () => void) {
          if (ev === "load") loadListeners.add(fn);
        },
        removeEventListener(ev: string, fn: () => void) {
          if (ev === "load") loadListeners.delete(fn);
        },
        remove() {
          this.removed = true;
        },
      };
      return el;
    },
    body: {
      append(el: (typeof appended)[number]) {
        appended.push(el);
      },
    },
  };

  g.window = fakeWindow;
  g.document = fakeDocument;

  return {
    appended,
    messageListeners,
    dispatchMessage(event: Partial<MessageEvent>) {
      for (const fn of [...messageListeners]) fn(event as MessageEvent);
    },
    restore() {
      if (saved.window === undefined) delete g.window;
      else g.window = saved.window;
      if (saved.document === undefined) delete g.document;
      else g.document = saved.document;
    },
  };
}

test("strudel tears down on onStudioLeave, blocks paused Browser Studio evaluations, and resets selected on onStudioClear", async () => {
  const dom = installFakeDom();
  try {
    setStudioStorageGate(() => true);

    // Start an evaluation so an iframe is created and awaiting its ready handshake.
    const evalPromise = strudel.evaluate('s("bd*4")');
    // Wait a tick for bridge.info() and iframe append.
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(dom.appended.length, 1, "first iframe should be mounted");
    assert.equal(strudel.selected(), "strudel");
    const firstFrame = dom.appended[0];

    // Simulate Browser Studio sign-out/cross-tab pause (`onStudioLeave` + storage gate false).
    setStudioStorageGate(() => false);
    notifyStudioLeave();

    await assert.rejects(evalPromise, /paused|cancelled/i);
    assert.equal(firstFrame.removed, true, "onStudioLeave must immediately detach Strudel iframe");
    assert.equal(dom.messageListeners.size, 0, "onStudioLeave must remove message listeners");
    assert.equal(strudel.evaluating(), false);

    // While paused, evaluate must fail closed without creating a new iframe.
    await assert.rejects(strudel.evaluate('s("hh*8")'), /paused/i);
    assert.equal(dom.appended.length, 1, "paused Browser Studio must not spawn a Strudel iframe");

    // onStudioClear must reset selected back to "tone".
    notifyStudioClear();
    assert.equal(strudel.selected(), "tone", "onStudioClear must reset selected engine to tone");
  } finally {
    setStudioStorageGate(() => true);
    notifyStudioClear();
    dom.restore();
  }
});

test("strudel cancels orphaned initialize() timer after teardown so a newly created healthy iframe is never clobbered", async () => {
  const dom = installFakeDom();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const scheduled: Array<{ id: number; delay: number; fn: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  (globalThis as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void, delay = 0) => {
    const entry = { id: nextTimerId++, delay, fn, cleared: false };
    scheduled.push(entry);
    return entry.id as unknown as ReturnType<typeof setTimeout>;
  };
  (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = (id: unknown) => {
    const found = scheduled.find((t) => t.id === id);
    if (found) found.cleared = true;
  };
  try {
    setStudioStorageGate(() => true);

    // 1. Start evaluation #1; iframe #1 arms its 15_000 ms init timer.
    const eval1 = strudel.evaluate('s("bd*4")');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(dom.appended.length, 1);
    const initTimer1 = scheduled.find((t) => t.delay === 15000);
    assert.ok(initTimer1, "first initialize() should arm a 15s timeout");

    // 2. Tear down via onStudioLeave while iframe #1 is still awaiting ready.
    notifyStudioLeave();
    await assert.rejects(eval1, /paused|cancelled/i);
    assert.equal(initTimer1.cleared, true, "teardown must cancel iframe #1's 15s init timer");

    // 3. Start evaluation #2; iframe #2 initializes and completes handshake.
    const eval2 = strudel.evaluate('s("cp*2")');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(dom.appended.length, 2);
    const frame2 = dom.appended[1];
    const token2 = "0123456789abcdef0123456789abcdef";
    dom.dispatchMessage({
      source: frame2.contentWindow as unknown as MessageEventSource,
      origin: "http://127.0.0.1:43123",
      data: { channel: "omnisynth-strudel", type: "ready", token: token2 },
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    // Reply ok to the evaluate RPC posted to frame2.
    const postedEval = frame2.contentWindow.posted[0] as { id: number };
    assert.ok(postedEval && typeof postedEval.id === "number");
    dom.dispatchMessage({
      source: frame2.contentWindow as unknown as MessageEventSource,
      origin: "http://127.0.0.1:43123",
      data: {
        channel: "omnisynth-strudel",
        type: "reply",
        token: token2,
        id: postedEval.id,
        ok: true,
        state: { playing: true, cps: 0.5, audioContext: "running" },
      },
    });
    await eval2;

    // 4. Even if the old timer callback were somehow invoked late, frame2 must stay intact and live.
    initTimer1.fn();
    await Promise.resolve();
    assert.equal(frame2.removed, false, "stale init timeout must never remove a newer healthy iframe");
    assert.ok(dom.messageListeners.size > 0, "stale init timeout must never detach the newer iframe's listener");
  } finally {
    (globalThis as unknown as { setTimeout: unknown }).setTimeout = realSetTimeout;
    (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = realClearTimeout;
    setStudioStorageGate(() => true);
    notifyStudioClear();
    dom.restore();
  }
});
