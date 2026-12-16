import { expect, test } from "bun:test";
import { planComputerCall } from "../src/model-actions";

const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const host = { ...target, width: 100, height: 75, requestId: "turn-1" };
const ai = (...actions: unknown[]) => planComputerCall(host, { provider: "openai", actions });
const claude = (input: unknown) => planComputerCall(host, { provider: "anthropic", input });
const move = { type: "move", x: 0, y: 74 } as const;

test("equivalent inputs produce the same window-scoped calls", () => {
  for (const button of ["left", "middle", "right"]) {
    expect(claude({ action: `${button}_click`, coordinate: [99, 0] }))
      .toEqual(ai({ type: "click", button, x: 99, y: 0 }));
  }
  expect(claude({ action: "mouse_move", coordinate: [0, 74] })).toEqual(ai(move));
  expect(claude({ action: "screenshot" })).toEqual(ai({ type: "screenshot" }));
  expect(ai({ type: "screenshot" })).toEqual({ name: "orbit_observe", arguments: { ...target, mode: "image" } });
  const text = "مرحبا 🌱";
  expect(claude({ action: "type", text })).toEqual(ai({ type: "type", text }));
  expect(ai(move, { type: "type", text })).toEqual({ name: "orbit_act", arguments: {
    requestId: host.requestId, actions: [{ ...target, ...move }, { ...target, type: "text", text }], capture: { format: "image" },
  } });
});

test("reject the entire plan rather than clipping, dropping or approximating actions", () => {
  for (const bad of [{ ...move, x: 100 }, { ...move, y: 75 }, { ...move, x: 0.1 }, { ...move, y: -1 },
    { ...move, windowId: "c".repeat(32) }, { type: "screenshot" }, { type: "wait" },
    { type: "type", text: "\0" }, { type: "type", text: "\ud800" }, { type: "type", text: "🌱".repeat(4001) }])
    expect(() => ai(move, bad)).toThrow();
  expect(() => claude({ action: "left_click", coordinate: [1, 1], key: "ctrl" })).toThrow();
  expect(() => claude({ action: "left_click" })).toThrow();
  expect(() => planComputerCall(host, { provider: "openai", actions: [move], sessionId: "other" })).toThrow();
  expect(() => ai()).toThrow();
  expect(() => ai(...Array(17).fill(move))).toThrow();
  expect(() => ai(...Array(16).fill(move))).not.toThrow();
  expect(() => ai(...Array(4).fill({ type: "type", text: "a".repeat(16000) }))).toThrow();
});
