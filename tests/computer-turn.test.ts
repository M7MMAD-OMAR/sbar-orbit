import { test, expect } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { beginComputerTurn, beginVerifiedTurn } from "../src/computer-turn";
import { executeProviderResponse } from "../src/provider-turn";
import { executeStoredResponse, initializeProviderClaims } from "../src/provider-claims";
import { renderAct, renderObservation } from "../src/observation-output";

const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const frame = () => ({ ...target, mimeType: "image/png", image: png, width: 1, height: 1, surfaceWidth: 1, surfaceHeight: 1, capturedAt: Date.now() });
const receipt = { type: "move", index: 0, status: "ok" };
const result = () => ({ ok: true, completed: 1, receipts: [receipt], capture: frame() });
const move = { type: "move", x: 0, y: 0 } as const;
const input = { provider: "openai", actions: [move] };
const allow = async () => true;
const call = { type: "computer_call", id: "item", call_id: "open", status: "completed", pending_safety_checks: [], actions: [move] };
const response = { object: "response", id: "resp", status: "completed", output: [{ type: "reasoning" }, call] };
const tool = { type: "tool_use", name: "computer", id: "anth", input: { action: "mouse_move", coordinate: [0, 0] } };
const message = { type: "message", role: "assistant", stop_reason: "tool_use", id: "msg", content: [{ type: "text" }, tool] };

test("both formats execute via a bound stdio client and read back one image", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-turn-")), socket = join(root, "broker.sock");
  const sessionId = crypto.randomUUID();
  const calls: unknown[] = [];
  const broker = Bun.serve({ unix: socket, async fetch(request) {
    const body = await request.json() as { method: string };
    calls.push(body);
    return Response.json({ ok: true, result: body.method === "session.act" ? result() : frame() });
  } });
  const client = new Client({ name: "turn", version: "1" });
  try {
    const launcher = process.platform === "win32"
      ? { command: process.execPath, args: [resolve("src/mcp.ts"), "--bound"] }
      : { command: resolve("bin/sbar-orbit"), args: ["mcp", "--bound"] };
    await client.connect(new StdioClientTransport({ ...launcher,
      env: { ORBIT_SOCKET: socket, ORBIT_SESSION_ID: sessionId, ORBIT_CONVERSATION_ID: "turn-test",
        ORBIT_USAGE_DIR: join(root, "usage") }, stderr: "pipe" }));
    for (const [provider, data] of [["openai", response], ["anthropic", message]] as const) {
      let verified = 0;
      const turn = await beginVerifiedTurn(client, target, new AbortController().signal, async ({ before, after, plan }) => {
        expect(calls).toHaveLength(3);
        expect(before).toBe(turn.frame);
        expect(after).not.toBe(before);
        expect(after.data).toBe(png);
        expect(plan.arguments.actions).toEqual([{ ...target, ...move }]);
        verified++;
        return true;
      });
      expect(turn.frame.data).toBe(png);
      const { frame: after, block } = await executeProviderResponse(turn, provider, data, async binding => {
        expect(binding).toEqual({ provider, requestId: turn.requestId, responseId: data.id,
          callId: provider === "openai" ? "open" : "anth" });
        return true;
      }, async plan => {
        if (plan.name !== "orbit_act") return false;
        plan.arguments.actions.length = 0; // The reviewer receives a copy.
        return true;
      });
      expect(after.data).toBe(png);
      expect(verified).toBe(1);
      expect(block).toEqual(provider === "openai"
        ? { type: "computer_call_output", call_id: "open", output: { type: "computer_screenshot", image_url: `data:image/png;base64,${png}` } }
        : { type: "tool_result", tool_use_id: "anth", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }] });
      await expect(turn.execute(data, allow)).rejects.toThrow("consumed");
      const read = { method: "session.observe", params: { sessionId, ...target } };
      expect(calls.splice(0)).toEqual([read, read, { method: "session.act", params: { sessionId, requestId: turn.requestId,
        actions: [{ ...target, ...move }], capture: { format: "image" } } }]);
    }
  } finally {
    await client.close(); broker.stop(true); await rm(root, { recursive: true, force: true });
  }
}, 15000);

test("verified turns reject batches and read-only proposals before review", async () => {
  const calls: string[] = [];
  for (const actions of [[move, move], [{ type: "screenshot" }]]) {
    const turn = await beginVerifiedTurn({ async callTool(plan) {
      calls.push(plan.name); return renderObservation(frame());
    } }, target, new AbortController().signal, allow);
    await expect(turn.execute({ provider: "openai", actions }, async () => {
      calls.push("review"); return true;
    })).rejects.toThrow("exactly one");
    await expect(turn.execute(input, allow)).rejects.toThrow("consumed");
  }
  expect(calls).toEqual(["orbit_observe", "orbit_observe"]);
});

test("postcondition failure suppresses provider output and spends the durable claim", async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "orbit-verify-"));
  const root = join(dir, "ledger"), calls: string[] = [];
  try {
    initializeProviderClaims(root);
    const run = async () => {
      const turn = await beginVerifiedTurn({ async callTool(plan) {
        calls.push(plan.name);
        return plan.name === "orbit_act" ? renderAct(result()) : renderObservation(frame());
      } }, target, new AbortController().signal, async ({ before, after }) => {
        calls.push("verify"); return before.data !== after.data;
      });
      return executeStoredResponse(root, turn, "openai", response, allow);
    };
    await expect(run()).rejects.toThrow("Postcondition unconfirmed");
    await expect(run()).rejects.toThrow("Unclaimed");
    expect(calls).toEqual(["orbit_observe", "orbit_observe", "orbit_act", "verify", "orbit_observe"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("abort during stalled approval or verification discards the turn", async () => {
  for (const stage of ["review", "verify"]) {
    const calls: string[] = [], controller = new AbortController(), started = Promise.withResolvers<void>();
    const wait = async () => { started.resolve(); return new Promise<boolean>(() => {}); };
    const turn = await beginVerifiedTurn({ async callTool(plan) {
      calls.push(plan.name);
      return plan.name === "orbit_act" ? renderAct(result()) : renderObservation(frame());
    } }, target, controller.signal, stage === "verify" ? wait : allow);
    const pending = turn.execute(input, stage === "review" ? wait : allow);
    await started.promise;
    controller.abort(new Error("owner cancelled"));
    await expect(pending).rejects.toThrow("owner cancelled");
    await expect(turn.execute(input, allow)).rejects.toThrow("consumed");
    expect(calls.filter(name => name === "orbit_act")).toHaveLength(stage === "review" ? 0 : 1);
  }
}, 1500);

test("refused provider call stays spent on a later host turn", async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "orbit-replay-"));
  const root = join(dir, "ledger");
  const requests: string[] = [];
  try {
    initializeProviderClaims(root);
    async function decide() {
      const turn = await beginComputerTurn({ async callTool(plan) {
        requests.push(plan.name); return renderObservation(frame());
      } }, target, new AbortController().signal);
      return executeStoredResponse(root, turn, "openai", response, async () => {
        requests.push("review"); return false;
      });
    }
    await expect(decide()).rejects.toThrow("not approved");
    await expect(decide()).rejects.toThrow("Unclaimed");
    expect(requests).toEqual(["orbit_observe", "review", "orbit_observe"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("reject incomplete, ambiguous and unsafe envelopes before approval", async () => {
  const calls: string[] = [];
  const turn = await beginComputerTurn({ async callTool(plan) {
    calls.push(plan.name); return renderObservation(frame());
  } }, target, new AbortController().signal);
  const claim = async () => { calls.push("claim"); return true; };
  for (const update of [{ status: "incomplete" }, { output: [call, call] }, { output: [call, { type: "function_call" }] },
    ...[{ status: "in_progress" }, { pending_safety_checks: [{}] }, { pending_safety_checks: undefined },
      { action: move }, { call_id: "" }].map(fields => ({ output: [{ ...call, ...fields }] }))])
    await expect(executeProviderResponse(turn, "openai", { ...response, ...update }, claim, allow)).rejects.toThrow("direct");
  for (const update of [{ stop_reason: "max_tokens" }, { content: [tool, tool] }, { content: [{ ...tool, name: "other" }] },
    { content: [{ ...tool, caller: { type: "code_execution" } }] }, { content: [] }])
    await expect(executeProviderResponse(turn, "anthropic", { ...message, ...update }, claim, allow)).rejects.toThrow("direct");
  expect(calls).toEqual(["orbit_observe"]);
  await expect(turn.execute(input, async () => false)).rejects.toThrow("consumed");
  const controller = new AbortController();
  const fresh = () => beginComputerTurn({ async callTool() { return renderObservation(frame()); } }, target, controller.signal);
  const single = { ...response, output: [{ ...call, actions: undefined, action: move }] };
  await expect(executeProviderResponse(await fresh(), "openai", single, async () => false, claim)).rejects.toThrow("Unclaimed");
  await expect(executeProviderResponse(await fresh(), "openai", single, async () => {
    controller.abort(); return true;
  }, claim)).rejects.toThrow();
  expect(calls).toEqual(["orbit_observe"]);
});

for (const failure of ["denied", "abort", "changed", "scaled", "stale", "dimensions", "wrong target"])
  test(`no write after ${failure}`, async () => {
    const controller = new AbortController(), calls: string[] = [];
    const turn = await beginComputerTurn({ async callTool(plan) {
      calls.push(plan.name);
      const value = frame();
      if (calls.length === 2) {
        if (failure === "abort") controller.abort();
        if (failure === "changed") value.image = png.replace("mNk", "mNl");
        if (failure === "scaled") value.surfaceWidth++;
        if (failure === "stale") value.capturedAt = 1;
        if (failure === "dimensions") value.width = value.surfaceWidth = 2;
        if (failure === "wrong target") value.windowId = target.appId;
      }
      return renderObservation(value);
    } }, target, controller.signal);
    await expect(turn.execute(input, async () => failure !== "denied")).rejects.toThrow();
    expect(calls).toEqual(Array(failure === "denied" ? 1 : 2).fill("orbit_observe"));
  });

for (const missing of [{ receipts: [] }, { receipts: [{ ...receipt, index: 1 }] }, { receipts: [{ ...receipt, status: "uncertain" }] },
  { captureError: {} }, { capture: undefined }, { capture: { ...frame(), expired: true, capturedAt: Date.now() } },
  { capture: { ...frame(), image: png.slice(0, 32) } }, { completed: 0 }, { ok: false }])
  test(`no replay after incomplete ${Object.keys(missing)[0]}`, async () => {
    let writes = 0;
    const turn = await beginComputerTurn({ async callTool(plan) {
      if (plan.name === "orbit_observe") return renderObservation(frame());
      writes++;
      const capture = "capture" in missing && missing.capture ? { ...missing.capture, capturedAt: Date.now() } : undefined;
      return renderAct({ ...result(), ...missing, ...(capture ? { capture } : {}) });
    } }, target, new AbortController().signal);
    await expect(turn.execute(input, allow)).rejects.toThrow();
    await expect(turn.execute(input, allow)).rejects.toThrow("consumed");
    expect(writes).toBe(1);
  });
