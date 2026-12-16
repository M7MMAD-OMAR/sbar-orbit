import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startBroker, call } from "../src/ipc";
import { NativeBackend } from "../src/hyprland";
import { OrbitError } from "../src/errors";
import { ownerCredentialPath, processStart, readOwnerCredential, resolveCaller, type ClientIdentity, type ProcessProbe } from "../src/caller";
import type { SessionOptions } from "../src/session";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { initializeProviderClaims } from "../src/provider-claims";
import { ConversationUsage } from "../src/conversation-usage";

/**
 * Two agents on one broker, over the real socket, with a fake native backend. Each agent is a real
 * process id (a sleeping child) so that killing it is a real disappearance the broker has to notice.
 */
const native = { planPath: "/fixture/host.json", controlDirectory: "/fixture/control" };
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

function agent(conversationId: string, host: string) {
  const child = Bun.spawn(["sleep", "600"], { stdout: "ignore", stderr: "ignore" });
  cleanups.push(() => { child.kill(); });
  const identity: ClientIdentity = { claim: { v: 1, kind: "adapter", pid: child.pid, start: processStart(child.pid), conversationId, host } };
  return { child, identity };
}

/** The plugin's lease table in miniature: one holder per workspace, refused with the plugin's own wording. */
function fakeNative(hang = false, hooks?: { parsed(x: unknown): void; send(x: number): Promise<void>; baseline?(): Promise<void>; closing(): void },
  capture?: (target: unknown, passive: boolean) => Promise<unknown>) {
  const held = new Map<number, string>();
  const closed: string[] = [];
  let counter = 0;
  const spy = spyOn(NativeBackend, "create").mockImplementation((async (_profile: string, _options: unknown, handoff: { workspace: number }) => {
    const existing = held.get(handoff.workspace);
    if (existing) throw new OrbitError("APPLICATION_BUSY", `The application client is already leased or native lease capacity is reached. Application client is already leased by lease ${existing} (worker pid 4242); its worker is alive`);
    const appId = (++counter).toString(16).padStart(32, "0");
    held.set(handoff.workspace, appId);
    const windowId = "f".repeat(32);
    return {
      capabilities: ["click"], surface: { width: 10, height: 10 },
      handoff: { workspace: handoff.workspace, appId, selectedWindowId: windowId, scope: "entire-wayland-client", clipboard: "shared", pointer: { x: 1, y: 1 },
        windows: [{ appId, windowId, title: `App ${handoff.workspace}`, width: 10, height: 10 }] },
      parseAction: (value: Record<string, unknown>) => { hooks?.parsed(value.x); return { ...value }; },
      act: async (action: { type: string; x: number }) => {
        await hooks?.send(action.x);
        return { response: "ok", type: action.type };
      },
      baseline: () => hooks?.baseline?.(),
      observe: (target: unknown) => capture?.(target, false),
      observePassive: (target: unknown) => capture?.(target, true),
      presence: async () => ({ title: "fake" }),
      onClose() {},
      close: async () => { hooks?.closing(); if (hang) await new Promise(() => {}); held.delete(handoff.workspace); closed.push(appId); },
    };
  }) as never);
  cleanups.push(() => spy.mockRestore());
  return { held, closed };
}

async function broker(session: SessionOptions = {}, probe?: ProcessProbe) {
  const started = await startBroker({ native, session: { pollMs: 100, graceSeconds: () => 1, closeDeadlineMs: 300, workspacePool: [20, 25], ...session }, probe });
  cleanups.push(() => started.close());
  return started;
}
const handoff = (workspace: number, task: string, extra: Record<string, unknown> = {}) =>
  ({ backend: "native", handoff: { workspace }, agentName: "Test", taskName: task, ...extra });
const code = async (promise: Promise<unknown>) => promise.then(() => "ok", (error: OrbitError) => `${error.code}: ${error.message}`);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("bound MCP reconnects to its conversation, refuses foreign control and stops only its own session", async () => {
  const { held } = fakeNative();
  const { socket } = await broker();
  const thread = crypto.randomUUID();
  const usageRoot = join(socket, "..", "usage");
  const usage = new ConversationUsage(thread, usageRoot);
  const a = agent(thread, "Host");
  const { sessionId } = await call(socket, "session.create", handoff(21, "Bound test"), undefined, a.identity) as { sessionId: string };
  const connect = async (conversationId: string) => {
    const client = new Client({ name: "test", version: "1" });
    cleanups.push(() => client.close());
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve("src/mcp.ts"), "--bound"], stderr: "pipe",
      env: { ORBIT_SOCKET: socket, ORBIT_SESSION_ID: sessionId, ORBIT_CONVERSATION_ID: conversationId,
        ORBIT_USAGE_DIR: usageRoot },
    }));
    return (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  };
  const other = await connect(crypto.randomUUID());
  for (const name of ["orbit_stop", "orbit_pause", "orbit_journal"]) {
    const denied = await other(name);
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).toContain("SESSION_NOT_OWNED");
  }
  const override = await other("orbit_stop", { conversationId: thread });
  expect(override.isError).toBe(true);
  expect(JSON.stringify(override.content)).toContain("INVALID_REQUEST");
  expect(held.has(21)).toBe(true);
  const mine = await connect(thread);
  expect((await mine("orbit_pause")).isError).not.toBe(true);
  await usage.set("off");
  expect((await mine("orbit_resume")).structuredContent).toMatchObject({ code: "ORBIT_DISABLED" });
  await usage.set("on");
  expect((await mine("orbit_resume")).isError).not.toBe(true);
  expect((await mine("orbit_stop")).isError).not.toBe(true);
  expect(held.has(21)).toBe(false);
}, 15000);

test("review rejects competing input queued ahead and owner pause during baseline", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const baseline = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const sends: number[] = [];
  const queued = Promise.withResolvers<void>();
  const sending = Promise.withResolvers<void>(), delivered = Promise.withResolvers<void>();
  const { held } = fakeNative(false, {
    parsed(x) { if (x === 2) queued.resolve(); }, closing() {},
    async send(x) {
      sends.push(x);
      if (x === 1) { sending.resolve(); await delivered.promise; }
    },
    async baseline() {
      if (!sends.length) { entered.resolve(); await release.promise; }
      else { baseline.resolve(); await finish.promise; }
    },
  }, async target => ({ ...target as object }));
  const { socket } = await broker();
  const { identity } = agent(crypto.randomUUID(), "Concurrent review");
  const { sessionId } = await call(socket, "session.create", handoff(21, "Concurrent"), undefined, identity) as { sessionId: string };
  const owner = { claim: identity.claim, ownerToken: readOwnerCredential(socket) };
  const target = { appId: held.get(21)!, windowId: "f".repeat(32) };
  const frame = async () => await call(socket, "session.observe", { sessionId, ...target, watch: true, guidance: true },
    undefined, identity) as { guidanceGeneration: string; inputRevision: string };
  const click = (x: number, snapshot?: Awaited<ReturnType<typeof frame>>) => call(socket, "session.act", {
    sessionId, requestId: crypto.randomUUID(), actions: [{ ...target, type: "click", button: "left", x, y: 0 }],
    ...(snapshot && { capture: { format: "image", reviewGeneration: snapshot.guidanceGeneration, inputRevision: snapshot.inputRevision } }),
  }, undefined, identity);
  try {
    const old = await frame();
    // Both requests pass admission with the same revision while the first baseline is held.
    const prior = click(1, old);
    await entered.promise;
    const stale = code(click(2, old));
    await queued.promise;
    release.resolve();
    await sending.promise;
    await expect(frame()).rejects.toMatchObject({ code: "PAUSED" });
    delivered.resolve();
    await prior;
    expect(await stale).toStartWith("PAUSED:");
    expect(sends).toEqual([1]);
    expect(await code(click(4, old))).toStartWith("PAUSED:");
    const pending = code(click(3, await frame()));
    await baseline.promise;
    const paused = call(socket, "session.pause", { sessionId }, undefined, owner);
    for (let i = 0; i < 50; ++i) {
      const [info] = await call(socket, "session.list", {}, undefined, owner) as { state: string }[];
      if (info?.state === "pausing") break;
      await delay(5);
    }
    finish.resolve();
    await paused;
    expect(await pending).toStartWith("PAUSED:");
    expect(sends).toEqual([1]);
  } finally { release.resolve(); delivered.resolve(); finish.resolve(); }
});

test("owner pause invalidates private review even after resume with identical pixels", async () => {
  const sends: number[] = [];
  const { held } = fakeNative(false, { parsed() {}, closing() {}, async send(x) { sends.push(x); } }, async target => ({
    ...target as object, image: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    mimeType: "image/png", width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1,
    capturedAt: Date.now(), observation: { mode: "passive-v1", cursorRefresh: "omitted" } }));
  const { socket } = await broker();
  const thread = crypto.randomUUID(), { identity } = agent(thread, "Review");
  const { sessionId } = await call(socket, "session.create", handoff(21, "Review"), undefined, identity) as { sessionId: string };
  const owner = { claim: identity.claim, ownerToken: readOwnerCredential(socket) };
  const target = { appId: held.get(21)!, windowId: "f".repeat(32) };
  const dir = join(socket, ".."), store = join(dir, "ledger");
  initializeProviderClaims(store);
  let requests = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    await req.text(); requests++;
    return Response.json({ object: "chat.completion", id: crypto.randomUUID(), choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ actions: [{ type: "click", button: "left", x: 0, y: 0 }] }) } }] });
  } });
  cleanups.push(() => model.stop(true));
  const interrupt = async () => {
    await call(socket, "session.pause", { sessionId }, undefined, owner);
    await call(socket, "session.resume", { sessionId }, undefined, owner);
  };
  async function run(at: string) {
    const proc = Bun.spawn([process.execPath, "scripts/review-local.ts"], { stdin: "pipe", stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env.PATH, HOME: dir, ORBIT_SOCKET: socket, ORBIT_USAGE_DIR: dir, ORBIT_CONVERSATION_ID: thread,
        ORBIT_SESSION_ID: sessionId, ORBIT_CLAIMS_DIR: store } });
    const send = async (value: unknown) => { proc.stdin.write(JSON.stringify(value) + "\n"); await proc.stdin.flush(); };
    try {
      await send({ ...target, model: "fixture", task: "Select", port: model.port });
      const stages: string[] = [];
      let pending = "";
      for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
        pending += chunk;
        if (!pending.endsWith("\n")) continue;
        const { nonce, stage } = JSON.parse(pending);
        pending = ""; stages.push(stage);
        if (stage === "verified") continue;
        if (at === "hold" && stage === "approve") {
          await interrupt();
          const exited = await Promise.race([proc.exited, new Promise(resolve => setTimeout(() => resolve(null), 1500).unref())]);
          expect(exited).toBe(1);
          continue;
        }

        if (stage === at) await interrupt();
        await send({ stage, nonce, accept: true });
      }
      return { stages, status: await proc.exited };
    } finally { proc.kill(); }
  }
  // A client can lose a race after its final recheck. The broker must reject it independently.
  const { guidanceGeneration, inputRevision } = await call(socket, "session.observe", { sessionId, ...target, watch: true, guidance: true },
    undefined, identity) as { guidanceGeneration: string; inputRevision: string };
  expect(guidanceGeneration).toBeString();
  await interrupt();
  await expect(call(socket, "session.act", { sessionId, requestId: crypto.randomUUID(),
    actions: [{ ...target, type: "click", button: "left", x: 0, y: 0 }],
    capture: { format: "image", reviewGeneration: guidanceGeneration, inputRevision } }, undefined, identity)).rejects.toMatchObject({ code: "PAUSED" });
  expect(sends).toEqual([]);

  const stale = await run("approve");
  expect(sends).toEqual([]);
  expect(stale).toEqual({ stages: ["share", "approve"], status: 1 });
  expect(await run("share")).toEqual({ stages: ["share"], status: 1 });
  expect(requests).toBe(1);
  expect(await run("hold")).toEqual({ stages: ["share", "approve"], status: 1 });

  expect(await run("verify")).toEqual({ stages: ["share", "approve", "verify"], status: 1 });
  expect(await run("none")).toEqual({ stages: ["share", "approve", "verify", "verified"], status: 0 });
  expect(sends).toEqual([0, 0]);
}, 15000);

test("guide sends one passive frame to loopback and never shares a capture interrupted by owner pause", async () => {
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const captures: boolean[] = [];
  const { held } = fakeNative(false, undefined, async (target, passive) => {
    captures.push(passive);
    if (captures.length === 2) { entered.resolve(); await release.promise; }
    return { ...target as object, image, mimeType: "image/png", width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1,
      capturedAt: Date.now(), observation: { mode: "passive-v1", cursorRefresh: "omitted" } };
  });
  const { socket } = await broker();
  const thread = crypto.randomUUID(), { identity } = agent(thread, "Guide");
  const { sessionId } = await call(socket, "session.create", handoff(21, "Guide"), undefined, identity) as { sessionId: string };
  const owner = { claim: identity.claim, ownerToken: readOwnerCredential(socket) };
  const requests: string[] = [];
  const newGate = () => ({ entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>(), closed: Promise.withResolvers<void>() });
  let inference: ReturnType<typeof newGate> | undefined;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests.push(await req.text());
    if (inference) {
      const gate = inference;
      req.signal.addEventListener("abort", () => gate.closed.resolve(), { once: true });
      gate.entered.resolve();
      await gate.release.promise;
    }
    return Response.json({ object: "chat.completion", id: "guide", choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ x: 0, y: 0 }) } }] });
  } });
  cleanups.push(() => model.stop(true));
  const guide = async () => {
    const dir = join(socket, "..");
    const proc = Bun.spawn(["bin/sbar-orbit", "guide", "--share-window", "-"], { stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env.PATH, HOME: dir, ORBIT_SOCKET: socket, ORBIT_USAGE_DIR: dir, ORBIT_CONVERSATION_ID: thread },
      stdin: new Blob([JSON.stringify({ sessionId, appId: held.get(21), windowId: "f".repeat(32),
        model: "fixture", task: "Locate save", port: model.port })]) });
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, out, err };
  };
  const first = await guide();
  expect(first.err).toBe("");
  expect(JSON.parse(first.out).result.point).toEqual({ x: 0, y: 0 });
  expect(requests[0]).toContain(image);
  const pending = guide();
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error("capture did not start"); })]);
    await call(socket, "session.pause", { sessionId }, undefined, owner);
    await call(socket, "session.resume", { sessionId }, undefined, owner);
  } finally { release.resolve(); }
  const blocked = await pending;
  expect(blocked.code).not.toBe(0);
  expect(blocked.out).toBe("");
  expect(JSON.parse(blocked.err).error.code).toBe("PAUSED");
  expect(captures).toEqual([true, true]);
  expect(requests).toHaveLength(1);
  for (const stop of [false, true]) {
    const gate = newGate();
    inference = gate;
    const delayed = guide();
    try {
      await Promise.race([gate.entered.promise, delayed.then(() => { throw new Error("model not reached"); })]);
      const start = performance.now();
      if (stop) await call(socket, "session.stop", { sessionId }, undefined, owner);
      else {
        await call(socket, "session.pause", { sessionId }, undefined, owner);
        await call(socket, "session.resume", { sessionId }, undefined, owner);
      }
      const interrupted = await Promise.race([Promise.all([gate.closed.promise, delayed]).then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500).unref())]);
      expect(interrupted).toBe(true);
      expect(performance.now() - start).toBeLessThan(1500);
    } finally { gate.release.resolve(); }
    const stale = await delayed;
    expect(stale.out).toBe("");
    expect(stale.code).not.toBe(0);
    if (!stop) expect(JSON.parse(stale.err).error.code).toBe("PAUSED");
  }
  expect(captures).toEqual([true, true, true, true]);
  expect(requests).toHaveLength(3);
}, 15000);


test("watch uses passive capture, keeps sessions separate and drops frames across pause and stop", async () => {
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  let entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let block = false;
  const calls: unknown[] = [];
  const { held } = fakeNative(false, undefined, async (target, passive) => {
    calls.push({ target, passive });
    if (block) { entered.resolve(); await release.promise; }
    return { ...target as object, width: 1, height: 1, surfaceWidth: 0.8, surfaceHeight: 0.8, capturedAt: Date.now(),
      image, mimeType: "image/png", observation: { mode: "passive-v1", cursorRefresh: "omitted" } };
  });
  const { socket } = await broker();
  const create = async (workspace: number) => {
    const thread = crypto.randomUUID(), { identity } = agent(thread, "Agent");
    const { sessionId } = await call(socket, "session.create", handoff(workspace, "Monitor"), undefined, identity) as { sessionId: string };
    const owner = { claim: identity.claim, ownerToken: readOwnerCredential(socket) };
    return { thread, sessionId, target: { appId: held.get(workspace)!, windowId: "f".repeat(32) },
      control: (method: string) => call(socket, method, { sessionId }, undefined, owner) };
  };
  const a = await create(21), b = await create(22);
  const watch = async ({ thread, sessionId, target }: typeof a) => {
    const client = new Client({ name: "watch", version: "1" });
    cleanups.push(() => client.close());
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("src/mcp.ts"), "--watch"],
      stderr: "pipe", env: { ORBIT_SOCKET: socket, ORBIT_SESSION_ID: sessionId, ORBIT_CONVERSATION_ID: thread,
        ORBIT_USAGE_DIR: join(socket, "..", "usage"), ORBIT_WATCH_WINDOW: `${target.appId}:${target.windowId}` } }));
    return () => client.callTool({ name: "orbit_observe", arguments: {} });
  };
  const readA = await watch(a), readB = await watch(b);
  expect((await (await watch({ ...a, thread: b.thread }))()).isError).toBe(true);
  expect(calls).toHaveLength(0);
  expect(JSON.stringify(await readA())).toContain(image);
  expect(calls).toEqual([{ target: a.target, passive: true }]);
  for (const method of ["session.pause", "session.stop"]) {
    entered = Promise.withResolvers<void>(); release = Promise.withResolvers<void>();
    block = true;
    const pending = readA();
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("capture did not start"); })]);
      block = false;
      await a.control(method);
      const before = calls.length;
      expect((await readA()).isError).toBe(true);
      expect(calls).toHaveLength(before);
      expect((await readB()).structuredContent).toMatchObject(b.target);
      if (method === "session.pause") await a.control("session.resume");
    } finally { release.resolve(); }
    expect((await pending).isError).toBe(true);
    expect(JSON.stringify(await pending)).not.toContain(image);
  }
  expect(held.has(21)).toBe(false);
  expect(held.has(22)).toBe(true);
}, 15000);


test("each agent sees its own sessions in full and the other as a summary with nothing to act with", async () => {
  fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string; ownerLabel: string };
  const theirs = await call(socket, "session.create", handoff(22, "Beta task"), undefined, b.identity) as { sessionId: string; ownerLabel: string };
  expect(mine.ownerLabel).toMatch(/^Claude \([0-9a-f]{4}\)$/);
  expect(theirs.ownerLabel).toMatch(/^Codex \([0-9a-f]{4}\)$/);

  const seenByA = await call(socket, "session.list", {}, undefined, a.identity) as Record<string, unknown>[];
  const full = seenByA.find(entry => entry.sessionId === mine.sessionId)!;
  expect(full.handoff).toBeDefined();
  const summary = seenByA.find(entry => entry.redacted)!;
  expect(summary).toEqual({ redacted: true, label: theirs.ownerLabel, taskName: "Beta task", application: "App 22", workspace: 22,
    state: "running", idleSeconds: expect.any(Number), ownerState: "connected" });
  expect(JSON.stringify(seenByA)).not.toContain(theirs.sessionId);

  const seenByB = await call(socket, "session.list", {}, undefined, b.identity) as Record<string, unknown>[];
  expect(seenByB.filter(entry => entry.sessionId).map(entry => entry.sessionId)).toEqual([theirs.sessionId]);
  expect(JSON.stringify(seenByB)).not.toContain(mine.sessionId);
});

test("another agent's session is refused on every verb, naming the owner and its state", async () => {
  fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string; ownerLabel: string };
  const sessionId = mine.sessionId;
  const requests: [string, Record<string, unknown>][] = [
    ["session.act", { sessionId, requestId: "r1", action: { type: "close-window", appId: "1".repeat(32), windowId: "f".repeat(32) } }],
    ["session.act", { sessionId, requestId: "r2", action: { type: "mouse-down", appId: "1".repeat(32), windowId: "f".repeat(32), x: 1, y: 1 } }],
    ["session.act", { sessionId, requestId: "r3", action: { type: "close-application", appId: "1".repeat(32) } }],
    ["session.pause", { sessionId }], ["session.resume", { sessionId }], ["session.stop", { sessionId }],
    ["session.forget", { sessionId }], ["session.narrow", { sessionId, allow: ["read"] }],
    ["session.observe", { sessionId }], ["session.presence", { sessionId }], ["session.journal", { sessionId }],
  ];
  for (const [method, params] of requests) {
    const answer = await code(call(socket, method, params, undefined, b.identity));
    expect(answer).toStartWith("SESSION_NOT_OWNED: ");
    expect(answer).toContain(mine.ownerLabel);
    expect(answer).toContain("running");
    expect(answer).toContain("Alpha task");
  }
  // Nothing happened to it, and its owner still can.
  const list = await call(socket, "session.list", {}, undefined, a.identity) as { state: string }[];
  expect(list[0]!.state).toBe("running");
  expect(await call(socket, "session.pause", { sessionId }, undefined, a.identity)).toMatchObject({ state: "paused" });
});

test("a request with no valid claim is an unidentified agent, never the owner, and the owner credential is private", async () => {
  fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string };
  const raw = (method: string, params: unknown, headers: Record<string, string> = {}) =>
    fetch("http://localhost/rpc", { unix: socket, method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ method, params }) }).then(r => r.json()) as Promise<{ ok: boolean; error?: { code: string }; result?: unknown }>;
  expect((await raw("session.stop", { sessionId: mine.sessionId })).error?.code).toBe("SESSION_NOT_OWNED");
  expect((await raw("session.stop", { sessionId: mine.sessionId }, { "x-orbit-caller": "!!not-base64-json" })).error?.code).toBe("SESSION_NOT_OWNED");
  // A claim for a process that does not exist, or whose start time is wrong, does not verify.
  const forged = (pid: number, start: string) => Buffer.from(JSON.stringify({ v: 1, kind: "adapter", pid, start, conversationId: "conv-a" })).toString("base64url");
  expect((await raw("session.stop", { sessionId: mine.sessionId }, { "x-orbit-caller": forged(a.child.pid, "1") })).error?.code).toBe("SESSION_NOT_OWNED");
  expect((await raw("session.stop", { sessionId: mine.sessionId }, { "x-orbit-caller": forged(999999, "1") })).error?.code).toBe("SESSION_NOT_OWNED");
  expect((await raw("session.stop", { sessionId: mine.sessionId }, { "x-orbit-owner": "0".repeat(64) })).error?.code).toBe("SESSION_NOT_OWNED");
  expect((await raw("session.list", {})).result).toEqual([expect.objectContaining({ redacted: true })]);

  expect((await stat(ownerCredentialPath(socket))).mode & 0o777).toBe(0o600);
  const token = readOwnerCredential(socket)!;
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  const asOwner = await raw("session.list", {}, { "x-orbit-owner": token });
  expect(asOwner.result).toEqual([expect.objectContaining({ sessionId: mine.sessionId, ownerState: "connected" })]);
  expect((await raw("session.stop", { sessionId: mine.sessionId }, { "x-orbit-owner": token })).ok).toBe(true);
});

test("the claim is checked against the process table", () => {
  const probe: ProcessProbe = { start: pid => pid === 50 ? "777" : undefined, owner: pid => pid === 51 ? 0 : 1000, alive: pid => pid === 50 || pid === 51 };
  const header = (value: object) => Buffer.from(JSON.stringify({ v: 1, kind: "adapter", ...value })).toString("base64url");
  expect(resolveCaller(header({ pid: 50, start: "777", host: "Claude" }), probe, 1000)).toMatchObject({ verified: true, role: "agent", id: "proc:50:777" });
  expect(resolveCaller(header({ pid: 50, start: "777", conversationId: "x" }), probe, 1000).id).toBe("conv:x");
  expect(resolveCaller(header({ pid: 50, start: "778" }), probe, 1000).verified).toBe(false);
  expect(resolveCaller(header({ pid: 51, start: "1" }), probe, 1000).verified).toBe(false);
  expect(resolveCaller(header({ pid: 52 }), probe, 1000).verified).toBe(false);
  expect(resolveCaller(undefined, probe, 1000).verified).toBe(false);
});

test("stop with scope mine stops exactly the caller's own sessions and lists them", async () => {
  const { closed } = fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex");
  const a1 = await call(socket, "session.create", handoff(21, "One"), undefined, a.identity) as { sessionId: string };
  const a2 = await call(socket, "session.create", handoff(22, "Two"), undefined, a.identity) as { sessionId: string };
  const b1 = await call(socket, "session.create", handoff(23, "Three"), undefined, b.identity) as { sessionId: string };
  const result = await call(socket, "session.stop", { scope: "mine" }, undefined, a.identity) as { stopped: { sessionId: string; taskName: string }[]; owner: string };
  expect(result.stopped.map(entry => entry.sessionId).sort()).toEqual([a1.sessionId, a2.sessionId].sort());
  expect(closed.length).toBe(2);
  const left = await call(socket, "session.list", {}, undefined, b.identity) as { sessionId?: string; state: string }[];
  expect(left.find(entry => entry.sessionId === b1.sessionId)!.state).toBe("running");
  await expect(call(socket, "session.stop", { scope: "mine", sessionId: b1.sessionId }, undefined, a.identity)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});

test("a killed adapter's sessions pause at once, stop after the grace period, and the lease comes free", async () => {
  const { held, closed } = fakeNative();
  const { socket } = await broker({ graceSeconds: () => 1.2 });
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string };
  await call(socket, "session.create", handoff(22, "Beta task"), undefined, b.identity);
  // The owner credential lets this test read the session by id without being either agent.
  const owner = { claim: b.identity.claim, ownerToken: readOwnerCredential(socket) };
  const state = async () => (await call(socket, "session.list", {}, undefined, owner) as { sessionId: string; state: string; ownerState: string }[]).find(entry => entry.sessionId === mine.sessionId)!;

  a.child.kill("SIGKILL");
  await a.child.exited;
  const killedAt = Date.now();
  let seen = await state();
  while (seen.state === "running" && Date.now() - killedAt < 3000) { await delay(50); seen = await state(); }
  expect(Date.now() - killedAt).toBeLessThan(1000);
  expect(["pausing", "paused"]).toContain(seen.state);
  expect(seen.ownerState).toBe("disconnected");
  expect(closed.length).toBe(0);
  expect(held.get(21)).toBeDefined();
  // The other agent was not touched.
  expect((await call(socket, "session.list", {}, undefined, b.identity) as { state: string }[]).filter(entry => entry.state === "running").length).toBe(1);

  // What a second agent is told while the dead one's session still holds the application.
  const busy = await code(call(socket, "session.create", handoff(21, "Gamma"), undefined, b.identity));
  expect(busy).toStartWith("APPLICATION_BUSY: ");
  expect(busy).toContain("Claude (");
  expect(busy).toContain('"Alpha task"');
  expect(busy).toContain("its adapter is gone");

  while ((await state()).state !== "closed" && Date.now() - killedAt < 5000) await delay(100);
  expect((await state()).state).toBe("closed");
  expect(Date.now() - killedAt).toBeGreaterThan(1100);
  expect(held.has(21)).toBe(false);
  expect(closed.length).toBe(1);
  expect(await call(socket, "session.create", handoff(21, "Gamma"), undefined, b.identity)).toMatchObject({ state: "running" });
});

test("a caller that returns inside the grace period keeps its sessions, paused until it resumes them", async () => {
  const { closed } = fakeNative();
  const { socket } = await broker({ graceSeconds: () => 1 });
  const first = agent("conv-a", "Claude");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, first.identity) as { sessionId: string };
  first.child.kill("SIGKILL"); await first.child.exited;
  await delay(400);
  const second = agent("conv-a", "Claude");
  expect(await call(socket, "session.list", {}, undefined, second.identity)).toEqual([expect.objectContaining({ sessionId: mine.sessionId, ownerState: "connected" })]);
  await delay(1500);
  expect(closed.length).toBe(0);
  expect(await call(socket, "session.resume", { sessionId: mine.sessionId }, undefined, second.identity)).toMatchObject({ state: "running" });
});

test("owner pause upgrades an agent pause and only the person can release it", async () => {
  fakeNative();
  const { socket } = await broker();
  const { identity } = agent("conv-a", "Agent");
  const owner = { claim: identity.claim, ownerToken: readOwnerCredential(socket) };
  const { sessionId } = await call(socket, "session.create", handoff(21, "Pause"), undefined, identity) as { sessionId: string };
  const run = (method: string, who = identity) => call(socket, method, { sessionId }, undefined, who);
  await run("session.pause");
  await run("session.pause", owner);
  await run("session.pause");
  expect(await code(run("session.resume"))).toStartWith("PAUSED:");
  expect(await code(run("session.control"))).toStartWith("PAUSED:");
  expect(await run("session.resume", owner)).toMatchObject({ state: "running" });
  await run("session.pause");
  expect(await run("session.resume")).toMatchObject({ state: "running" });
});

for (const forced of [false, true]) test(`owner stop fences queued input and late replies (${forced ? "deadline" : "normal"})`, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>(), closing = Promise.withResolvers<void>();
  const sent: number[] = [], repaired: string[] = [];
  const { held } = fakeNative(false, {
    parsed: x => { if (x === 4) queued.resolve(); },
    send: async x => {
      sent.push(x);
      if (x === 1) { entered.resolve(); await release.promise; }
    },
    closing: () => closing.resolve(),
  });
  const { socket } = await broker({ closeDeadlineMs: forced ? 40 : 3000,
    releaseLease: async id => { repaired.push(id); } });
  const a = agent("conv-a", "Agent"), b = agent("conv-b", "Other");
  const owner = { claim: b.identity.claim, ownerToken: readOwnerCredential(socket) };
  const { sessionId } = await call(socket, "session.create", handoff(21, "Blocked"), undefined, a.identity) as { sessionId: string };
  const appId = held.get(21)!;
  const click = (x: number) => ({ type: "click", appId, windowId: "f".repeat(32), x, y: 2 });
  const act = (requestId: string, input: object) => code(call(socket, "session.act", { sessionId, requestId, ...input }, undefined, a.identity));
  expect(await act("completed", { action: click(0) })).toBe("ok");
  const first = act("running", { actions: [click(1), click(2)], capture: { format: "image" } });
  try {
    await entered.promise;
    const pending = act("queued", { action: click(4) });
    await queued.promise;
    // Conflict proves admission completed before issuing stop, not just socket arrival.
    expect(await act("queued", { action: click(3) })).toStartWith("REQUEST_CONFLICT:");
    let acknowledged = false;
    const stop = call(socket, "session.stop", { sessionId }, undefined, owner).then(result => {
      acknowledged = true;
      return result;
    });
    await closing.promise;
    if (forced) await stop;
    expect(await act("new", { action: click(5) })).toStartWith("SESSION_CLOSED:");
    expect(acknowledged).toBe(forced);
    release.resolve();
    expect(await pending).toStartWith("SESSION_CLOSED:");
    expect(await first).toStartWith("SESSION_CLOSED:");
    expect(await stop).toMatchObject({ state: "closed" });
    expect(repaired).toEqual(forced ? [appId] : []);
    expect(await act("completed", { action: click(0) })).toStartWith("SESSION_CLOSED:");
    expect(sent).toEqual([0, 1]);
  } finally { release.resolve(); }
});

test("a session stuck in closing is forced closed and its plugin lease released without the repair path seeing it as live", async () => {
  const { held } = fakeNative(true);
  const released: { id: string; live: string[] }[] = [];
  const { socket } = await broker({ releaseLease: async (id, live) => { released.push({ id, live }); } });
  const a = agent("conv-a", "Claude");
  const one = await call(socket, "session.create", handoff(21, "Stuck"), undefined, a.identity) as { sessionId: string; handoff: { appId: string } };
  const two = await call(socket, "session.create", handoff(22, "Fine"), undefined, a.identity) as { handoff: { appId: string } };
  const started = Date.now();
  const result = await call(socket, "session.stop", { sessionId: one.sessionId }, undefined, a.identity) as { state: string };
  expect(result.state).toBe("closed");
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  expect(released).toEqual([{ id: one.handoff.appId, live: [two.handoff.appId] }]);
  expect(held.size).toBe(2); // the hung backend never let go itself; the broker did, and said so to the plugin path
  expect(await call(socket, "session.live-leases", {}, undefined, a.identity)).toEqual({ leases: [two.handoff.appId] });
});

test("busy names the holder, queues with wait, and hands over in order", async () => {
  fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex"), c = agent("conv-c", "Hermes");
  const held = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string; ownerLabel: string };

  const refused = await code(call(socket, "session.create", handoff(21, "Beta"), undefined, b.identity));
  expect(refused).toStartWith("APPLICATION_BUSY: Application client is already leased by ");
  expect(refused).toContain(held.ownerLabel);
  expect(refused).toContain('task "Alpha task"');
  expect(refused).toMatch(/idle \d+ s/);
  expect(refused).toContain("its adapter is alive");
  expect(refused).not.toContain("waiting for it");

  const waiting = call(socket, "session.create", handoff(21, "Beta", { wait: 10 }), undefined, b.identity);
  await delay(300);
  const behind = await code(call(socket, "session.create", handoff(21, "Gamma"), undefined, c.identity));
  expect(behind).toContain("You are number 2 of 2 waiting for it");
  await call(socket, "session.stop", { sessionId: held.sessionId }, undefined, a.identity);
  const got = await waiting as { ownerLabel: string; state: string };
  expect(got.state).toBe("running");
  expect(got.ownerLabel).toContain("Codex");
  // A waiter that gives up by timeout is told its place, and the application stays refused.
  const timeout = await code(call(socket, "session.create", handoff(21, "Late", { wait: 1 }), undefined, c.identity));
  expect(timeout).toStartWith("APPLICATION_BUSY: ");
  expect(timeout).toContain("Codex (");
});

test("opening without a workspace picks a free one per caller, never another agent's and never a shown one", async () => {
  fakeNative();
  const open = spyOn(NativeBackend, "openApplication").mockResolvedValue({ opened: true } as never);
  const inventory = spyOn(NativeBackend, "workspaceInventory").mockResolvedValue({ occupied: [], shown: [20] });
  const present = spyOn(NativeBackend, "present").mockRejectedValue(new Error("Opening must not present a workspace"));
  cleanups.push(() => { open.mockRestore(); inventory.mockRestore(); present.mockRestore(); });
  const { socket } = await broker();
  const a = agent("conv-a", "Claude"), b = agent("conv-b", "Codex"), c = agent("conv-c", "Hermes");
  // Agent B already holds a session on 21.
  await call(socket, "session.create", handoff(21, "Beta"), undefined, b.identity);
  const open1 = (identity: ClientIdentity, requestId: string) =>
    call(socket, "native.open", { requestId, applicationId: "org.example.App.desktop" }, undefined, identity) as Promise<{ opened?: boolean; workspace: number; allocated?: boolean }>;
  const first = await open1(a.identity, "a-1");
  expect(first).toEqual({ opened: true, workspace: 22, allocated: true });
  // The same identity is the same answer, with a single launch.
  expect(await open1(a.identity, "a-1")).toEqual(first);
  expect(open).toHaveBeenCalledTimes(1);
  // Fresh requests never reuse even this caller's previous opening destination.
  expect((await open1(a.identity, "a-2")).workspace).toBe(23);
  expect((await open1(c.identity, "c-1")).workspace).toBe(24);
  // An explicit workspace is still honoured and still passes through unchanged.
  expect(await call(socket, "native.open", { requestId: "x", workspace: 40, applicationId: "org.example.App.desktop" }, undefined, a.identity)).toEqual({ opened: true });
  // A dead agent can leave real windows behind. Inventory, not process death,
  // decides whether that workspace is occupied; B's own session on 21 also stays reserved.
  c.child.kill("SIGKILL"); await c.child.exited; await delay(400);
  inventory.mockResolvedValue({ occupied: [24], shown: [20] });
  expect((await open1(b.identity, "b-1")).workspace).toBe(25);
  expect(present).not.toHaveBeenCalled();
});

test("the owner credential is the only way to see other agents' ids from the command line", async () => {
  fakeNative();
  const { socket } = await broker();
  const a = agent("conv-a", "Claude");
  const mine = await call(socket, "session.create", handoff(21, "Alpha task"), undefined, a.identity) as { sessionId: string };
  const env = { ...process.env, ORBIT_SOCKET: socket, ORBIT_USAGE_DIR: await mkdtemp(join(tmpdir(), "orbit-usage-")) };
  const cli = async (args: string[], extra: Record<string, string> = {}) => {
    const child = Bun.spawn(["bun", resolve("src/cli.ts"), ...args], { env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    await child.exited;
    return { out, err };
  };
  // An agent's own shell, no conversation shared with A: summary only, and stopping A's session is refused.
  const stranger = await cli(["session", "list"], { ORBIT_CONVERSATION_ID: "conv-other", ORBIT_CALLER_LABEL: "Codex" });
  expect(stranger.out).not.toContain(mine.sessionId);
  expect(stranger.out).toContain('"redacted":true');
  const refused = await cli(["session", "stop", mine.sessionId], { ORBIT_CONVERSATION_ID: "conv-other", ORBIT_CALLER_LABEL: "Codex" });
  expect(refused.err).toContain("SESSION_NOT_OWNED");
  const none = await cli(["session", "stop", "--mine"], { ORBIT_CONVERSATION_ID: "conv-other", ORBIT_CALLER_LABEL: "Codex" });
  expect(JSON.parse(none.out).result.stopped).toEqual([]);
  // The same conversation as the adapter is the same caller, so it sees and stops its own.
  const same = await cli(["session", "list"], { ORBIT_CONVERSATION_ID: "conv-a", ORBIT_CALLER_LABEL: "Claude" });
  expect(same.out).toContain(mine.sessionId);
  // The person, presenting the credential: everything, and the right to stop it.
  const person = await cli(["session", "list", "--owner"], { ORBIT_CONVERSATION_ID: "conv-other" });
  expect(person.out).toContain(mine.sessionId);
  const stopped = await cli(["session", "stop", "--mine"], { ORBIT_CONVERSATION_ID: "conv-a", ORBIT_CALLER_LABEL: "Claude" });
  expect(JSON.parse(stopped.out).result.stopped.map((entry: { sessionId: string }) => entry.sessionId)).toEqual([mine.sessionId]);
}, 30_000);
