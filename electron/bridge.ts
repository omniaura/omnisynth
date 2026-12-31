import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { bridgeDir, discoveryPath } from "../shared/bridge-discovery";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { app, BrowserWindow } from "electron";
import type { Attachment, RendererBridgeInfo } from "../shared/ipc";
import { IPC } from "../shared/ipc";
import { sanitizeAttachmentMime } from "../shared/sanitize";
import {
  BridgeBodyBudgetError,
  BridgeBodyTimeoutError,
  BridgeBodyTooLargeError,
  buildBridgeAttachmentPolicyCheck,
  computeInlineAttachmentBytes,
  createBridgeBodyBudget,
  createBridgeGenerateBudget,
  type FileIdentity,
  isAllowedBridgeHost,
  isSameConsentedAttachmentPath,
  MAX_BRIDGE_ATTACHMENT_ID_CHARS,
  MAX_BRIDGE_INLINE_ATTACHMENT_BYTES,
  MAX_BRIDGE_PROMPT_CHARS,
  MAX_BRIDGE_TOTAL_INLINE_BYTES,
  MAX_QUEUED_BRIDGE_GENERATES,
  MAX_QUEUED_BRIDGE_INLINE_BYTES,
  parseQaPort,
  readRegularFileBounded,
  resolveAllowedBridgeAttachmentPath,
  resolveTrustedUserHome,
  validateBridgeAttachmentPathLexical,
  writePrivateFileAtomicNoFollow,
} from "./ipc-guard";
import { serveFrame } from "./strudel-assets";
import { errorMessage } from "../shared/errors";

/**
 * The OmniSynth bridge: a loopback HTTP + MCP (streamable HTTP, JSON-RPC)
 * server that other local apps — Ditto Desktop first — use to drive the DAW.
 *
 * Tool execution happens in the renderer (the engine lives there), so every
 * call is forwarded over IPC and awaited. A discovery file advertises the
 * port and bearer token while the app runs so clients never guess ports.
 *
 *   GET  /health                      -> { ok, version, pid, song }
 *   GET  /tools                       -> [{ name, description, parameters }]
 *   POST /tools/:name  { ...args }    -> { ok, result }
 *   POST /generate     { prompt, attachments?, mode?, source? } -> { ok, summary, state }
 *   GET  /state                       -> compact song state
 *   POST /mcp          JSON-RPC 2.0   -> initialize | tools/list | tools/call | ping
 *
 * Authorization: Bearer <token> on every route except /health.
 */

export interface BridgeInfo {
  port: number;
  token: string;
  pid: number;
  version: string;
  appPath: string;
  startedAt: string;
  protocol: 1;
}

export interface GenerateRequest {
  prompt: string;
  attachments?: Array<{ path: string } | Attachment>;
  mode?: "new" | "iterate";
  /** Who asked: e.g. "ditto-desktop:thread:abc". Shown in OmniSynth's run log. */
  source?: string;
  /** Wait for the run to finish (default) or return once accepted. */
  wait?: boolean;
}

interface RendererCall {
  id: string;
  kind: "tool" | "generate" | "state" | "tools";
  name?: string;
  args?: unknown;
  agentRun?: string;
}

interface RendererReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

// One 50 MiB attachment inline is ~67 MiB of base64 plus JSON.
const MAX_BODY_BYTES = 72 * 1024 * 1024;
// Non-attachment control routes (/tools/:name, /mcp) never accept inline binary attachments.
const MAX_CONTROL_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_BODY_READS = 16;
const MAX_INFLIGHT_BODY_BYTES = 96 * 1024 * 1024;
const MAX_BODY_IDLE_MS = 60_000;
const MAX_BODY_TOTAL_MS = 10 * 60_000;


class BridgeAttachmentBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeAttachmentBlockedError";
  }
}

const ATTACHMENT_GRANT_TTL_MS = 20 * 60_000;
const MAX_PENDING_BRIDGE_CALLS = 64;
const MAX_ATTACHMENT_GRANTS = 64;
const MAX_INLINE_ATTACHMENTS = 64;

/** Checking a mix renders it and may wait for a listening model, so a running agent gets longer than other apps. */
const AGENT_TOOL_MS = 150_000;

export class Bridge {
  private server: Server | null = null;
  private info: BridgeInfo | null = null;
  private pending = new Map<string, { resolve: (r: RendererReply) => void; timer: ReturnType<typeof setTimeout> }>();
  private attachmentGrants = new Map<string, { lexicalPaths: string[]; expiresAt: number; callId?: string }>();
  private callGrants = new Map<string, string>();
  /** Run id by token: each producer agent gets its own token, valid only on /mcp until its run ends. */
  private agentSessions = new Map<string, string>();
  private bodyBudget = createBridgeBodyBudget(MAX_CONCURRENT_BODY_READS, MAX_INFLIGHT_BODY_BYTES);
  private generateBudget = createBridgeGenerateBudget(MAX_QUEUED_BRIDGE_GENERATES, MAX_QUEUED_BRIDGE_INLINE_BYTES);
  private windowProvider: () => BrowserWindow | null;
  private readAttachments: (entries: FileIdentity[], reverify?: (entry: FileIdentity) => void) => Attachment[];
  private dataDir: string | undefined;
  private blockFilePathAttachments: boolean;

  constructor(opts: {
    window: () => BrowserWindow | null;
    readAttachments: (entries: FileIdentity[], reverify?: (entry: FileIdentity) => void) => Attachment[];
    dataDir?: string;
    blockFilePathAttachments?: boolean;
  }) {
    this.windowProvider = opts.window;
    this.readAttachments = opts.readAttachments;
    this.dataDir = opts.dataDir;
    this.blockFilePathAttachments = Boolean(opts.blockFilePathAttachments);
  }

  get current(): BridgeInfo | null {
    return this.info;
  }

  /** Public subset safe to return over IPC to the renderer (never exposes the bearer token). */
  get publicInfo(): RendererBridgeInfo | null {
    if (!this.info) return null;
    const { token: _token, ...rest } = this.info;
    return rest;
  }

  /** Let one producer agent run reach the studio's tools. */
  openAgentSession(runId: string): { url: string; token: string; close: () => void } {
    if (!this.info) throw new Error("OmniSynth's local bridge is not running. Reopen the app and try again.");
    const token = randomBytes(24).toString("base64url");
    this.agentSessions.set(token, runId);
    return { url: `http://127.0.0.1:${this.info.port}/mcp`, token, close: () => { this.agentSessions.delete(token); } };
  }

  private agentRunFor(authorization: string): string | undefined {
    let found: string | undefined;
    for (const [token, runId] of this.agentSessions) if (sameSecret(authorization, `Bearer ${token}`)) found = runId;
    return found;
  }

  private attachmentPolicyOpts() {
    const trustedHome = resolveTrustedUserHome();
    const envHome = homedir();
    return {
      home: trustedHome,
      additionalHomes: envHome !== trustedHome ? [envHome] : undefined,
      userDataDir: app.getPath("userData"),
      bridgeDataDir: bridgeDir(this.dataDir),
      xdgConfigHome: process.env.XDG_CONFIG_HOME,
      dittoConfigDir: process.env.DITTO_CONFIG_DIR,
      dittoHomeDirs: [process.env.DITTO_DESKTOP_HOME, process.env.DITTO_HOME, process.env.T3CODE_HOME],
    };
  }

  private deleteAttachmentGrant(grantId: string): void {
    const entry = this.attachmentGrants.get(grantId);
    if (entry?.callId) this.callGrants.delete(entry.callId);
    this.attachmentGrants.delete(grantId);
  }

  private pruneExpiredAttachmentGrants(now = Date.now()): void {
    for (const [id, entry] of this.attachmentGrants) {
      if (entry.expiresAt < now) {
        if (entry.callId) this.callGrants.delete(entry.callId);
        this.attachmentGrants.delete(id);
      }
    }
  }

  /** Consume a one-time generate attachment grant and read its paths after user consent. */
  consumeAttachmentGrant(grantId: string): Attachment[] {
    if (this.blockFilePathAttachments) {
      this.deleteAttachmentGrant(grantId);
      return [];
    }
    this.pruneExpiredAttachmentGrants();
    const grant = this.attachmentGrants.get(grantId);
    if (!grant) return [];
    this.deleteAttachmentGrant(grantId);
    // Resolve, validate, and pin `(dev, ino)` ONLY AFTER user consent so pre-consent bridge/MCP
    // requests never touch the filesystem or trigger macOS TCC prompts on unconsented paths.
    // Refuse user-controlled symlink redirection away from the consented lexical path, then
    // re-verify each `(dev, ino)` right before opening it to close post-consent TOCTOU windows.
    const policyOpts = this.attachmentPolicyOpts();
    const entries: FileIdentity[] = [];
    for (const lexicalPath of grant.lexicalPaths) {
      const check = resolveAllowedBridgeAttachmentPath(lexicalPath, policyOpts);
      if (
        !check.ok ||
        check.dev === undefined ||
        check.ino === undefined ||
        !isSameConsentedAttachmentPath(lexicalPath, check.realPath)
      ) {
        throw new Error("An attachment changed or became unavailable after consent; please retry.");
      }
      entries.push({ realPath: check.realPath, dev: check.dev, ino: check.ino });
    }
    const reverifyEntry = (entry: FileIdentity) => {
      const check = resolveAllowedBridgeAttachmentPath(entry.realPath, policyOpts);
      if (
        !check.ok ||
        check.realPath !== entry.realPath ||
        check.dev === undefined ||
        check.ino === undefined ||
        check.dev !== entry.dev ||
        check.ino !== entry.ino
      ) {
        throw new Error("An attachment changed or became unavailable after consent; please retry.");
      }
    };
    return entries.length ? this.readAttachments(entries, reverifyEntry) : [];
  }

  async start(): Promise<BridgeInfo> {
    if (this.info) return this.info;
    const token = randomBytes(24).toString("base64url");
    // Any escaped error answers 500 instead of becoming an unhandled rejection in the main process.
    const server = createServer((req, res) => {
      this.handle(req, res, token).catch(() => {
        if (!res.headersSent) json(res, 500, { error: "internal_error" });
        else res.end();
      });
    });
    server.headersTimeout = 15_000;
    const rawBridgePort = process.env.OMNISYNTH_BRIDGE_PORT;
    const bridgePort = rawBridgePort?.trim();
    const isEphemeralPort = bridgePort !== undefined && /^0+$/.test(bridgePort);
    const listenPort = bridgePort && !isEphemeralPort ? Number(parseQaPort(bridgePort) ?? NaN) : 0;
    if (bridgePort && !isEphemeralPort && !Number.isInteger(listenPort)) {
      throw new Error("OMNISYNTH_BRIDGE_PORT must be a valid TCP port (1..65535, or 0 for an ephemeral port)");
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(listenPort, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    this.server = server;
    this.info = { port, token, pid: process.pid, version: app.getVersion(), appPath: app.getPath("exe"), startedAt: new Date().toISOString(), protocol: 1 };
    try {
      const path = discoveryPath(this.dataDir);
      writePrivateFileAtomicNoFollow(path, JSON.stringify(this.info, null, 2));
    } catch (err) {
      this.stop();
      throw err;
    }
    return this.info;
  }

  stop(): void {
    const owned = this.info;
    if (owned) {
      try {
        const path = discoveryPath(this.dataDir);
        const raw = readRegularFileBounded(path, 64 * 1024, { noFollow: true, noFollowAncestors: true }).toString("utf-8");
        const parsed = JSON.parse(raw) as { pid?: unknown; token?: unknown };
        if (parsed && parsed.pid === owned.pid && parsed.token === owned.token) {
          rmSync(path, { force: true });
        }
      } catch {
        /* discovery file already removed, replaced, or owned by another instance */
      }
    }
    this.server?.close();
    this.server = null;
    this.info = null;
    this.agentSessions.clear();
    this.attachmentGrants.clear();
    this.callGrants.clear();
    this.generateBudget.clear();
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ id, ok: false, error: "bridge is shutting down" });
    }
    this.pending.clear();
  }

  /** Clear renderer-bound pending calls, attachment grants, and queued generate budgets on window close/reload. */
  resetRendererState(): void {
    this.agentSessions.clear();
    this.attachmentGrants.clear();
    this.callGrants.clear();
    this.generateBudget.clear();
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ id, ok: false, error: "OmniSynth window is not open" });
    }
    this.pending.clear();
  }

  /** Renderer replies arrive here (wired from main.ts via ipcMain.on). */
  onReply(reply: RendererReply): void {
    if (!reply || typeof reply !== "object" || typeof reply.id !== "string") return;
    // Release queued generate slot/memory reservation and revoke any attachment grant tied to
    // this call ID even if the 5s wait:false ACK timer already removed `reply.id` from `this.pending`
    // (e.g. user clicked Cancel on a slow consent dialog or finished generation later).
    this.generateBudget.release(reply.id);
    const linkedGrantId = this.callGrants.get(reply.id);
    if (linkedGrantId) {
      this.deleteAttachmentGrant(linkedGrantId);
    }
    const p = this.pending.get(reply.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(reply.id);
    p.resolve(reply);
  }

  private dispatchRendererCall(
    call: Omit<RendererCall, "id">,
    timeoutMs: number,
    explicitId?: string,
  ): { ok: true; id: string; promise: Promise<RendererReply> } | { ok: false; status: 429 | 503; error: string } {
    const win = this.windowProvider();
    if (!win || win.isDestroyed()) return { ok: false, status: 503, error: "OmniSynth window is not open" };
    if (this.pending.size >= MAX_PENDING_BRIDGE_CALLS) {
      return { ok: false, status: 429, error: "too many concurrent bridge requests" };
    }
    const id = explicitId ?? randomBytes(8).toString("hex");
    if (call.kind === "generate" && call.args && typeof call.args === "object") {
      const grantId = (call.args as { attachmentGrantId?: unknown }).attachmentGrantId;
      if (typeof grantId === "string" && grantId) {
        const grant = this.attachmentGrants.get(grantId);
        if (grant) {
          grant.callId = id;
          this.callGrants.set(id, grantId);
        }
      }
    }
    const promise = new Promise<RendererReply>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, error: `timed out after ${Math.round(timeoutMs / 1000)}s` });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      win.webContents.send(IPC.bridgeCall, { id, ...call } satisfies RendererCall);
    });
    return { ok: true, id, promise };
  }

  private callRenderer(call: Omit<RendererCall, "id">, timeoutMs: number): Promise<RendererReply> {
    const dispatched = this.dispatchRendererCall(call, timeoutMs);
    if (!dispatched.ok) return Promise.resolve({ id: "", ok: false, error: dispatched.error });
    return dispatched.promise;
  }

  private async handle(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    // A malformed request target (e.g. http://x:99999/) must be a 400, not an unhandled rejection in main.
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return json(res, 400, { error: "invalid_request_target" });
    }
    const frame = url.pathname.startsWith("/strudel/") ? "strudel" : url.pathname.startsWith("/hydra/") ? "hydra" : null;
    const port = this.info?.port ?? 0;
    if (!isAllowedBridgeHost(req.headers.host, port, { strictLoopbackIp: Boolean(frame) })) {
      return json(res, 403, { error: "forbidden_origin" });
    }
    if (req.headers["service-worker"]) {
      return json(res, 403, { error: "forbidden_service_worker" });
    }
    if (req.method === "GET" && frame) {
      return serveFrame(frame, url.pathname, res);
    }
    res.setHeader("Cache-Control", "no-store");
    // Loopback only; still refuse browser cross-origin use so a web page can't drive the DAW.
    if (req.headers.origin) return json(res, 403, { error: "forbidden_origin" });
    const auth = req.headers.authorization ?? "";
    const authorized = sameSecret(auth, `Bearer ${token}`);
    if (url.pathname === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        return json(res, 405, { error: "method_not_allowed" });
      }
      if (req.method === "HEAD") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.end();
        return;
      }
      const state = authorized ? await this.callRenderer({ kind: "state" }, 3000) : null;
      return json(res, 200, { ok: true, version: this.info?.version, pid: process.pid, song: state?.ok ? state.result : null });
    }
    const agentRun = authorized || url.pathname !== "/mcp" ? undefined : this.agentRunFor(auth);
    if (!authorized && !agentRun) return json(res, 401, { error: "invalid_token", message: "Authorization: Bearer <token> from bridge.json is required." });

    try {
      if (url.pathname === "/tools" && req.method === "GET") {
        const r = await this.callRenderer({ kind: "tools" }, 5000);
        return r.ok ? json(res, 200, r.result) : json(res, 500, { error: r.error });
      }
      if (url.pathname === "/state" && req.method === "GET") {
        const r = await this.callRenderer({ kind: "state" }, 5000);
        return r.ok ? json(res, 200, r.result) : json(res, 500, { error: r.error });
      }
      if (url.pathname.startsWith("/tools/") && req.method === "POST") {
        let name: string;
        try {
          name = decodeURIComponent(url.pathname.slice("/tools/".length));
        } catch {
          return json(res, 400, { error: "invalid_tool_name" });
        }
        const rawArgs = await this.readJsonBody(req, MAX_CONTROL_BODY_BYTES);
        if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
          return json(res, 400, { ok: false, error: "tool arguments must be a JSON object" });
        }
        const args = rawArgs as Record<string, unknown>;
        const r = await this.callRenderer({ kind: "tool", name, args }, 60_000);
        // A closed window or a renderer timeout is unavailability, not a bad request.
        return json(res, r.ok ? 200 : /not open|timed out|shutting down/.test(r.error ?? "") ? 503 : 400, { ok: r.ok, result: r.result, error: r.error });
      }
      if (url.pathname === "/generate" && req.method === "POST") {
        const rawBody = await this.readJsonBody(req, MAX_BODY_BYTES);
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
          return json(res, 400, { ok: false, error: "generate body must be a JSON object" });
        }
        const body = rawBody as GenerateRequest;
        if (typeof body.prompt !== "string" || body.prompt.length > MAX_BRIDGE_PROMPT_CHARS) {
          return json(res, 400, { ok: false, error: `prompt must be a string up to ${MAX_BRIDGE_PROMPT_CHARS} characters` });
        }
        if (body.mode !== undefined && body.mode !== "new" && body.mode !== "iterate") {
          return json(res, 400, { ok: false, error: 'mode must be "new" or "iterate"' });
        }
        if (body.source !== undefined && (typeof body.source !== "string" || body.source.length > 512)) {
          return json(res, 400, { ok: false, error: "source must be a string up to 512 characters" });
        }
        if (body.attachments !== undefined && !Array.isArray(body.attachments)) {
          return json(res, 400, { ok: false, error: "attachments must be an array" });
        }
        const win = this.windowProvider();
        if (!win || win.isDestroyed() || win.webContents.isLoading()) return json(res, 503, { ok: false, error: "OmniSynth window is not ready" });
        if (this.pending.size >= MAX_PENDING_BRIDGE_CALLS) {
          return json(res, 429, { ok: false, error: "too many concurrent bridge requests" });
        }
        const prepared = this.prepareAttachments(body.attachments);
        const callId = randomBytes(8).toString("hex");
        const reserved = this.generateBudget.tryReserve(callId, prepared.retainedInlineBytes);
        if (!reserved.ok) {
          if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
          return json(res, 429, {
            ok: false,
            error:
              reserved.reason === "memory_budget"
                ? "too many queued inline attachment bytes; complete or cancel existing requests first"
                : "too many pending generate requests; complete or cancel existing requests first",
          });
        }
        const wait = body.wait !== false;
        const dispatched = this.dispatchRendererCall(
          {
            kind: "generate",
            args: {
              prompt: body.prompt,
              mode: body.mode,
              source: body.source,
              attachments: prepared.inline,
              attachmentPaths: prepared.paths,
              attachmentGrantId: prepared.grantId,
            },
          },
          wait ? 15 * 60_000 : 5000,
          callId,
        );
        if (!dispatched.ok) {
          this.generateBudget.release(callId);
          if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
          return json(res, dispatched.status, { ok: false, error: dispatched.error });
        }
        if (!wait) {
          // Do not release the generate slot or delete the grant on the 5-second wait:false ACK
          // timeout — the renderer job is still awaiting user consent/generation and will release
          // both in `onReply()` when consent is declined or generation finishes (or on window reset).
          void dispatched.promise.then((r) => {
            if (!r.error?.startsWith("timed out after")) {
              this.generateBudget.release(callId);
              if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
            }
          });
          return json(res, 202, { ok: true, accepted: true });
        }
        try {
          const r = await dispatched.promise;
          return json(res, r.ok ? 200 : /not open|timed out|shutting down/.test(r.error ?? "") ? 503 : 500, { ok: r.ok, ...(typeof r.result === "object" && r.result ? (r.result as object) : {}), error: r.error });
        } finally {
          this.generateBudget.release(callId);
          if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
        }
      }
      if (url.pathname === "/mcp" && req.method === "POST") {
        let rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
        try {
          const parsed = await this.readJsonBody(req, MAX_CONTROL_BODY_BYTES);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } });
          }
          rpc = parsed as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("invalid JSON body:")) {
            return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
          }
          throw err;
        }
        if (!Object.prototype.hasOwnProperty.call(rpc, "id") && typeof rpc.method === "string" && rpc.method.startsWith("notifications/")) {
          res.statusCode = 202;
          res.end();
          return;
        }
        return json(res, 200, await this.mcp(rpc, agentRun));
      }
      if (url.pathname === "/mcp" && (req.method === "GET" || req.method === "DELETE")) {
        // No server-initiated stream; sessions are stateless.
        res.statusCode = 405;
        res.end();
        return;
      }
      return json(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof BridgeAttachmentBlockedError) return json(res, 403, { ok: false, error: err.message });
      if (err instanceof BridgeBodyBudgetError) {
        res.setHeader("Connection", "close");
        res.once("finish", () => req.socket?.destroy());
        return json(res, 429, { error: "too_many_requests" });
      }
      if (err instanceof BridgeBodyTooLargeError) {
        res.setHeader("Connection", "close");
        res.once("finish", () => req.socket?.destroy());
        return json(res, 413, { error: "body_too_large" });
      }
      if (err instanceof BridgeBodyTimeoutError) {
        res.setHeader("Connection", "close");
        res.once("finish", () => req.socket?.destroy());
        return json(res, 408, { error: "request_timeout" });
      }
      return json(res, 500, { error: errorMessage(err) });
    }
  }

  private readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
    return this.bodyBudget.readJson(req, maxBytes, { idleMs: MAX_BODY_IDLE_MS, totalMs: MAX_BODY_TOTAL_MS });
  }

  /**
   * Validate file-path attachments against sensitive/credential locations and
   * defer disk reads behind a one-time grant until the user approves consent.
   */
  private prepareAttachments(list: GenerateRequest["attachments"]): { inline: Attachment[]; paths: string[]; grantId?: string; retainedInlineBytes: number } {
    if (!Array.isArray(list) || !list.length) return { inline: [], paths: [], retainedInlineBytes: 0 };
    const rawPaths = list
      .filter((a): a is { path: string } => typeof a === "object" && a !== null && typeof (a as { path?: unknown }).path === "string" && !("data" in a))
      .map((a) => a.path);
    const inline: Attachment[] = [];
    let totalInlineBytes = 0;
    let retainedInlineBytes = 0;
    for (const item of list) {
      if (typeof item !== "object" || item === null || !("data" in item) || typeof item.data !== "string") continue;
      if (inline.length >= MAX_INLINE_ATTACHMENTS) {
        throw new BridgeAttachmentBlockedError(`too many inline attachments (maximum ${MAX_INLINE_ATTACHMENTS})`);
      }
      const kind = item.kind === "image" || item.kind === "audio" || item.kind === "text" ? item.kind : "text";
      const safeMime = sanitizeAttachmentMime(kind, item.mime);
      if (!safeMime) {
        const detail = kind === "image" ? "unsupported image MIME type (allowed: png, jpeg, webp, gif)" : "unsupported audio MIME type";
        throw new BridgeAttachmentBlockedError(detail);
      }
      const rawBytes = Buffer.byteLength(item.data, "utf8");
      const maxEncodedBytes = kind === "text" ? MAX_BRIDGE_INLINE_ATTACHMENT_BYTES : Math.ceil((MAX_BRIDGE_INLINE_ATTACHMENT_BYTES * 4) / 3) + 1024;
      if (rawBytes > maxEncodedBytes) {
        throw new BridgeAttachmentBlockedError(
          `inline attachment exceeds maximum size of ${Math.round(MAX_BRIDGE_INLINE_ATTACHMENT_BYTES / (1024 * 1024))} MiB`,
        );
      }
      let normalizedData = item.data;
      if (kind !== "text") {
        // Normalize whitespace-wrapped RFC 2045 base64 and require strict non-empty canonical base64
        // so downstream multimodal builders (e.g. `@heyditto/sdk` `audioPart`) never throw on bad input.
        const stripped = item.data.replace(/\s+/g, "");
        if (!stripped || stripped.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
          throw new BridgeAttachmentBlockedError(`inline ${kind} attachment must be non-empty valid base64`);
        }
        const pad = (4 - (stripped.length % 4)) % 4;
        const padded = pad ? stripped + "=".repeat(pad) : stripped;
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(padded)) {
          throw new BridgeAttachmentBlockedError(`inline ${kind} attachment must be non-empty valid base64`);
        }
        normalizedData = padded;
      }
      const decodedBytes = computeInlineAttachmentBytes(kind, normalizedData);
      if (decodedBytes > MAX_BRIDGE_INLINE_ATTACHMENT_BYTES) {
        throw new BridgeAttachmentBlockedError(
          `inline attachment exceeds maximum size of ${Math.round(MAX_BRIDGE_INLINE_ATTACHMENT_BYTES / (1024 * 1024))} MiB`,
        );
      }
      totalInlineBytes += Math.max(decodedBytes, kind === "text" ? rawBytes : Math.ceil((rawBytes * 3) / 4));
      if (totalInlineBytes > MAX_BRIDGE_TOTAL_INLINE_BYTES) {
        throw new BridgeAttachmentBlockedError(
          `inline attachments exceed total limit of ${Math.round(MAX_BRIDGE_TOTAL_INLINE_BYTES / (1024 * 1024))} MiB`,
        );
      }
      retainedInlineBytes += Buffer.byteLength(normalizedData, "utf8");
      const rawId = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, MAX_BRIDGE_ATTACHMENT_ID_CHARS) : randomBytes(6).toString("hex");
      inline.push({
        id: rawId,
        kind,
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 120) : "attachment",
        mime: safeMime,
        data: normalizedData,
        size: decodedBytes,
      });
    }
    const paths: string[] = [];
    const seenPaths = new Set<string>();
    const policyOpts = this.attachmentPolicyOpts();
    if (rawPaths.length > 64) throw new BridgeAttachmentBlockedError("too many file-path attachments (maximum 64)");
    if (rawPaths.length > 0 && this.blockFilePathAttachments) {
      throw new BridgeAttachmentBlockedError("file-path attachments are disabled in packaged QA sessions");
    }
    const checkPathPolicy = rawPaths.length > 0 ? buildBridgeAttachmentPolicyCheck(policyOpts) : undefined;
    for (const p of rawPaths) {
      // Pure lexical pre-consent validation (zero filesystem I/O on user paths) so pre-consent
      // requests cannot probe macOS TCC-protected directories or act as an existence oracle while
      // the app is idle, busy, or window-closed.
      const check = validateBridgeAttachmentPathLexical(p, policyOpts, checkPathPolicy);
      if (!check.ok) {
        // Return a uniform error without path names or missing/type/sensitive distinctions so
        // pre-consent requests cannot be used as a local filesystem existence or TCC oracle.
        throw new BridgeAttachmentBlockedError("attachment path is blocked or unavailable");
      }
      if (!seenPaths.has(check.lexicalPath)) {
        seenPaths.add(check.lexicalPath);
        paths.push(check.lexicalPath);
      }
    }
    if (!paths.length) return { inline, paths: [], retainedInlineBytes };
    const now = Date.now();
    this.pruneExpiredAttachmentGrants(now);
    if (this.attachmentGrants.size >= MAX_ATTACHMENT_GRANTS) {
      throw new BridgeAttachmentBlockedError("too many pending attachment grants; complete or cancel existing requests first");
    }
    const grantId = randomBytes(16).toString("hex");
    this.attachmentGrants.set(grantId, { lexicalPaths: paths, expiresAt: now + ATTACHMENT_GRANT_TTL_MS });
    return { inline, paths, grantId, retainedInlineBytes };
  }

  /** Minimal MCP server: initialize, ping, tools/list, tools/call. */
  private async mcp(rpc: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }, agentRun?: string): Promise<unknown> {
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: rpc.id ?? null, result });
    const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: rpc.id ?? null, error: { code, message } });
    switch (rpc.method) {
      case "initialize":
        return reply({
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "omnisynth", version: this.info?.version ?? "0" },
          instructions: agentRun
            ? "The studio you are producing in. Every change to the music goes through these tools."
            : "OmniSynth is an LLM-native DAW running on this machine. Use omnisynth_generate for a whole song from a prompt (and optional image/audio/text attachments); use the individual DAW tools to add tracks, design patches, wire modulation, set evolution rules and arrange sections. Call get_state first when editing an existing song.",
        });
      case "notifications/initialized":
        return { jsonrpc: "2.0", id: rpc.id ?? null, result: {} };
      case "ping":
        return reply({});
      case "tools/list": {
        const r = await this.callRenderer({ kind: "tools", agentRun }, 5000);
        if (!r.ok) return error(-32000, r.error ?? "tools unavailable");
        const tools = (r.result as Array<{ name: string; description: string; parameters: unknown }>).map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters }));
        // The producer itself must not start another producer.
        if (!agentRun) tools.unshift({
          name: "omnisynth_generate",
          description: "Run OmniSynth's Perceive→Orchestrate pipeline: build or iterate a whole song from a prompt and optional attachments (file paths to images, audio, lyrics/notes). Returns the producer's summary and the resulting song state. Takes 1-6 minutes.",
          inputSchema: {
            type: "object",
            properties: {
              prompt: { type: "string" },
              attachments: { type: "array", items: { type: "string" }, description: "absolute file paths" },
              mode: { type: "string", enum: ["new", "iterate"], description: "new clears the current song first" },
            },
            required: ["prompt"],
          },
        });
        return reply({ tools });
      }
      case "tools/call": {
        const params = rpc.params && typeof rpc.params === "object" && !Array.isArray(rpc.params) ? rpc.params : {};
        const name = String(params.name ?? "");
        const rawArgs = params.arguments;
        if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
          return error(-32602, "tool arguments must be an object");
        }
        const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
        if (agentRun && name === "omnisynth_generate") return error(-32602, "unknown tool");
        if (name === "omnisynth_generate") {
          if (typeof args.prompt !== "string" || args.prompt.length > MAX_BRIDGE_PROMPT_CHARS) {
            return reply({ content: [{ type: "text", text: `Error: prompt must be a string up to ${MAX_BRIDGE_PROMPT_CHARS} characters` }], isError: true });
          }
          if (args.mode !== undefined && args.mode !== "new" && args.mode !== "iterate") {
            return reply({ content: [{ type: "text", text: 'Error: mode must be "new" or "iterate"' }], isError: true });
          }
          const win = this.windowProvider();
          if (!win || win.isDestroyed() || win.webContents.isLoading()) {
            return reply({ content: [{ type: "text", text: "Error: OmniSynth window is not ready" }], isError: true });
          }
          let prepared: ReturnType<Bridge["prepareAttachments"]>;
          try {
            if (args.attachments !== undefined) {
              if (!Array.isArray(args.attachments) || args.attachments.length > 64 || !args.attachments.every((p) => typeof p === "string")) {
                return reply({ content: [{ type: "text", text: "Error: attachments must be an array of at most 64 file paths" }], isError: true });
              }
            }
            const raw = Array.isArray(args.attachments) ? (args.attachments as string[]) : [];
            prepared = this.prepareAttachments(raw.map((p) => ({ path: p })));
          } catch (err) {
            return reply({ content: [{ type: "text", text: `Error: ${errorMessage(err)}` }], isError: true });
          }
          const callId = randomBytes(8).toString("hex");
          const reserved = this.generateBudget.tryReserve(callId, prepared.retainedInlineBytes);
          if (!reserved.ok) {
            if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
            return reply({
              content: [{ type: "text", text: "Error: too many pending generate requests; complete or cancel existing requests first" }],
              isError: true,
            });
          }
          try {
            const dispatched = this.dispatchRendererCall(
              {
                kind: "generate",
                args: {
                  prompt: String(args.prompt ?? ""),
                  attachments: prepared.inline,
                  attachmentPaths: prepared.paths,
                  attachmentGrantId: prepared.grantId,
                  mode: args.mode,
                  source: "mcp",
                },
              },
              15 * 60_000,
              callId,
            );
            if (!dispatched.ok) {
              this.generateBudget.release(callId);
              return reply({ content: [{ type: "text", text: `Error: ${dispatched.error}` }], isError: true });
            }
            const r = await dispatched.promise;
            const text = r.ok ? JSON.stringify(r.result) : `Error: ${r.error}`;
            return reply({ content: [{ type: "text", text }], isError: !r.ok });
          } finally {
            this.generateBudget.release(callId);
            if (prepared.grantId) this.deleteAttachmentGrant(prepared.grantId);
          }
        }
        const r = await this.callRenderer({ kind: "tool", name, args, agentRun }, AGENT_TOOL_MS);
        const text = r.ok ? (typeof r.result === "string" ? r.result : JSON.stringify(r.result) ?? String(r.result)) : `Error: ${r.error}`;
        return reply({ content: [{ type: "text", text }], isError: !r.ok });
      }
      default:
        return error(-32601, `method not found: ${rpc.method}`);
    }
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}

/** Constant-time comparison so response timing can't reveal how much of the token matched. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
