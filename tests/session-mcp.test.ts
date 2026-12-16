import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createSessionMcpServer } from "../src/session-mcp";
import { ConversationUsage } from "../src/conversation-usage";
import { planComputerCall } from "../src/model-actions";

const launcher = process.platform === "win32"
  ? { command: process.execPath, args: [resolve("src/mcp.ts")] }
  : { command: resolve("bin/sbar-orbit"), args: ["mcp"] };

test("session adapter fixes every call to its own Orbit session", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-bound-mcp-"));
  const socket = join(root, "broker.sock");
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const broker = Bun.serve({ unix: socket, async fetch(request) {
    const body = await request.json() as { method: string; params: Record<string, unknown> };
    requests.push(body);
    return Response.json({ ok: true, result: { owner: body.params.sessionId } });
  } });
  const clients: Client[] = [];
  const connect = async (sessionId: string) => {
    const client = new Client({ name: "bound-session-test", version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: launcher.command,
      args: [...launcher.args, "--bound"], cwd: process.cwd(),
      env: { ORBIT_SOCKET: socket, ORBIT_SESSION_ID: sessionId, ORBIT_CONVERSATION_ID: "fixture-thread",
        ORBIT_USAGE_DIR: join(root, "usage") }, stderr: "pipe" }));
    return client;
  };
  const tool = async (client: Client, name: string, args: Record<string, unknown>) =>
    CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  try {
    const a = await connect(first);
    const b = await connect(second);
    expect((await a.listTools()).tools.map(entry => entry.name).sort()).toEqual([
      "orbit_act", "orbit_journal", "orbit_narrow", "orbit_observe", "orbit_pause",
      "orbit_resume", "orbit_stop",
    ]);
    const action = { type: "move", appId: "a".repeat(32), windowId: "b".repeat(32), x: 5, y: 6 };
    expect((await tool(a, "orbit_act", { requestId: "a", action, sessionId: second })).isError).not.toBe(true);
    expect((await tool(b, "orbit_act", { requestId: "b", action, sessionId: first })).isError).not.toBe(true);
    expect(requests).toEqual([
      { method: "session.act", params: { requestId: "a", action, sessionId: first } },
      { method: "session.act", params: { requestId: "b", action, sessionId: second } },
    ]);
    expect((await tool(a, "orbit_create", {})).isError).toBe(true);
    expect(requests).toHaveLength(2);
    const host = { appId: action.appId, windowId: action.windowId, width: 10, height: 10 };
    const move = { type: "move", x: action.x, y: action.y };
    const batch = planComputerCall({ ...host, requestId: "batch" }, { provider: "openai", actions: Array(16).fill(move) });
    const single = planComputerCall({ ...host, requestId: "single" },
      { provider: "anthropic", input: { action: "mouse_move", coordinate: [5, 6] } });
    for (const plan of [batch, single]) expect((await a.callTool(plan)).isError).not.toBe(true);
    expect(requests.slice(2)).toEqual([16, 1].map(count => ({ method: "session.act", params: {
      sessionId: first, requestId: count === 16 ? "batch" : "single", actions: Array(count).fill(action), capture: { format: "image" },
    } })));
    expect((await tool(a, "orbit_stop", { sessionId: second })).isError).not.toBe(true);
    expect(requests.at(-1)).toEqual({ method: "session.stop", params: { sessionId: first } });
  } finally {
    await Promise.allSettled(clients.map(client => client.close()));
    broker.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("watch exposes only one pinned image and filters foreign frames, errors and disabled reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-watch-")), socket = join(root, "broker.sock");
  const appId = "a".repeat(32), windowId = "b".repeat(32), sessionId = crypto.randomUUID();
  const usage = new ConversationUsage("watch-test", root);
  const calls: unknown[] = [];
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  let mode = "fresh";
  const broker = Bun.serve({ unix: socket, async fetch(request) {
    calls.push(await request.json());
    if (mode === "off") await usage.set("off");
    if (mode === "error") return Response.json({ ok: false, error: { code: "POLICY_DENIED", message: "secret" } });
    return Response.json({ ok: true, result: { appId, windowId: mode === "foreign" ? appId : windowId,
      observation: mode === "legacy" ? undefined : { mode: "passive-v1", cursorRefresh: "omitted" },
      capturedAt: mode === "stale" ? 1 : Date.now(), width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1,
      mimeType: "image/png", image: mode === "malformed" ? "YWJj" : png, title: "secret", tree: "secret" } });
  } });
  const client = new Client({ name: "watch-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: launcher.command, args: [...launcher.args, "--watch"],
      env: { ORBIT_SOCKET: socket, ORBIT_SESSION_ID: sessionId, ORBIT_CONVERSATION_ID: "watch-test",
        ORBIT_WATCH_WINDOW: `${appId}:${windowId}`, ORBIT_USAGE_DIR: root }, stderr: "pipe" }));
    expect((await client.listTools()).tools.map(x => x.name)).toEqual(["orbit_observe"]);
    const ask = (name = "orbit_observe", args = {}) => client.callTool({ name, arguments: args });
    for (const name of ["orbit_act", "orbit_pause", "orbit_resume", "orbit_stop", "orbit_journal", "orbit_narrow"])
      expect((await ask(name)).isError).toBe(true);
    expect((await ask(undefined, { conversationId: "other" })).isError).toBe(true);
    expect(calls).toHaveLength(0);
    const fresh = await ask(undefined, { windowId: appId, appId: windowId, sessionId: "other", format: "text", refs: true });
    expect(fresh.isError).not.toBe(true);
    expect(JSON.stringify(fresh)).toContain(png);
    expect(JSON.stringify(fresh)).not.toContain("secret");
    expect(calls).toEqual([{ method: "session.observe", params: { appId, windowId, sessionId, watch: true } }]);
    for (mode of ["foreign", "stale", "legacy", "malformed", "error", "off", "disabled"]) {
      const denied = await ask();
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied)).not.toMatch(/secret|iVBOR|YWJj/);
    }
    expect(calls).toHaveLength(7);
  } finally { await client.close(); broker.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("watch never degrades to control or global tools", async () => {
  const valid = `${"a".repeat(32)}:${"b".repeat(32)}`;
  for (const [args, binding] of [[["--watch"], "bad"], [["--watch"], undefined], [["--bound"], valid],
    [[], valid], [["--watch", "--bound"], valid], [[], ""]] as const) {
    const child = Bun.spawn([launcher.command, ...launcher.args, ...args], { env: { PATH: process.env.PATH, HOME: tmpdir(),
      ORBIT_WATCH_WINDOW: binding, ORBIT_SESSION_ID: args.length ? crypto.randomUUID() : undefined,
      ORBIT_CONVERSATION_ID: "watch-test", ORBIT_SOCKET: "/tmp/unused.sock" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe("");
  }
});

test("session adapter refuses an invalid binding", () => {
  expect(() => createSessionMcpServer("/tmp/broker.sock", "not-a-session")).toThrow();
});

test("standalone session adapter also refuses a missing host conversation", async () => {
  const child = Bun.spawn([process.execPath, resolve("src/session-mcp.ts")], {
    env: { ORBIT_SESSION_ID: crypto.randomUUID(), ORBIT_SOCKET: "/tmp/unused.sock" },
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  expect(await child.exited).toBe(2);
  expect(await new Response(child.stdout).text()).toBe("");
  expect(await new Response(child.stderr).text()).toContain("fixed host conversation");
});

test("launcher never falls through to global MCP for invalid bound requests", async () => {
  for (const [args, session, thread = "fixture-thread"] of [
    [["--bound"], crypto.randomUUID(), null],
    [["--bound"], crypto.randomUUID(), ""], [["--bound"], crypto.randomUUID(), " padded"],
    [["--bound"], ""], [["--bound"], "bad"], [["--bound", "extra"], crypto.randomUUID()],
    [["--boun"], crypto.randomUUID()], [[], crypto.randomUUID()],
  ] as const) {
    const child = Bun.spawn([launcher.command, ...launcher.args, ...args], {
      env: { ...process.env, ORBIT_CONVERSATION_ID: thread ?? undefined, ORBIT_SESSION_ID: session,
        T3CODE_THREAD_ID: undefined, CODEX_THREAD_ID: undefined, HERMES_SESSION_ID: undefined, ORBIT_SOCKET: "/tmp/unused.sock" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe("");
    expect(await new Response(child.stderr).text()).toContain("mcp [--bound]");
  }
});
