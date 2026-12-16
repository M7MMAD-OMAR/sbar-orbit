import { expect, test } from "bun:test";
import { fixture, panel } from "./demo";
import { watch, orbit, type Source } from "./stream";
import { renderObservation } from "../../src/observation-output";

const no = () => { throw new Error("Unexpected callback"); };
test("only exact acknowledged MCP image reads, identical frames suppressed", async () => {
  const { target, revoked } = fixture([]);
  const calls: unknown[] = [];
  const source = orbit({ async callTool(params) {
    calls.push(params);
    return renderObservation({ appId: target.appId, windowId: target.windowId, width: 320, height: 180,
      mimeType: "image/png", image: panel("red"), capturedAt: Date.now() });
  } }, target, revoked);
  const stats = await watch(source, async () => "red", () => {}, 2);
  const { workspace: _, ...ids } = target;
  expect(calls).toEqual(Array(2).fill({ name: "orbit_observe", arguments: { ...ids, format: "image" } }));
  expect(stats).toMatchObject({ frames: 2, unchanged: 1, started: 1, published: 1 });
});

test("only newest pending revision survives a slow reader", async () => {
  const source = fixture(["red", "green", "blue"]);
  const consumed: string[] = [], published: string[] = [];
  const gate = Promise.withResolvers<void>();
  const observe = source.observe;
  let count = 0;
  source.observe = async (...args) => {
    if (++count === 3) setTimeout(gate.resolve, 10);
    return observe(...args);
  };
  const stats = await watch(source, async png => { consumed.push(png); await gate.promise; return png; },
    v => published.push(v.label), 3);
  expect(consumed).toEqual([panel("red"), panel("blue")]);
  expect(published).toEqual([panel("blue")]);
  expect(stats).toMatchObject({ replaced: 1, stale: 1, published: 1 });
});

test("same-turn decision completion cannot strand the final capture", async () => {
  const source = fixture(["green", "blue"]);
  const first = Promise.withResolvers<string>();
  const observe = source.observe;
  let seen = false;
  source.observe = async (...args) => {
    if (seen) first.resolve("green");
    seen = true;
    return observe(...args);
  };
  const labels: string[] = [];
  await watch(source, async png => png === panel("green") ? first.promise : "blue", v => labels.push(v.label), 2);
  expect(labels.at(-1)).toBe("blue");
});

test("revocation before capture or during a stalled decision fails closed", async () => {
  const lease = new AbortController();
  const source = fixture(["red"], lease.signal);
  const running = watch(source, async () => { lease.abort(new Error("paused")); return new Promise<string>(() => {}); }, no, 1);
  await expect(running).rejects.toThrow("paused");
  await expect(watch({ ...source, observe: no }, no, no, 1)).rejects.toThrow("paused");
});

test("reject mismatched identity, invalid image, missing metadata, errors and expired frames", async () => {
  for (const patch of [{ windowId: "other" }, { appId: "foreign" }, { capturedAt: 1 },
    { capturedAt: Date.now() + 60000 }, { width: 10 }, { image: "bad" }, { isError: true }]) {
    const source: Source = fixture([]);
    source.observe = async () => ({ ...renderObservation({ appId: "fixture", windowId: "panel",
      image: panel("blue"), width: 320, height: 180, mimeType: "image/png", capturedAt: Date.now(), ...patch }),
      isError: patch.isError });
    await expect(watch(source, no, no, 1)).rejects.toThrow(/Invalid|Untrusted/);
  }
});

test("late results and failed deciders never publish", async () => {
  const stats = await watch(fixture(["red"]), async () => { await Bun.sleep(100); return "late"; }, no, 1, 50);
  expect(stats.stale).toBe(1);
  await expect(watch(fixture(["red"]), no, no, 1)).rejects.toThrow("Decision failed");
});
