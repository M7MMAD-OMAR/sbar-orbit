import { expect, test } from "bun:test";
import { decision, reviewer } from "../scripts/review-terminal";
import { reviewSequence } from "../src/review-request";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const sessionId = crypto.randomUUID(), nonce = crypto.randomUUID();
const target = { appId: "a".repeat(32), windowId: "b".repeat(32) };
const frame = { ...target, data: png, width: 1, height: 1 };
const share = { stage: "share", sessionId, nonce, evidence: { frame, port: 123, protocol: "ollama", model: "vision", task: "select" } };
const plan = { arguments: { requestId: crypto.randomUUID(), actions: [{ ...target, type: "text", text: "a\u001b]52;bad\u0007\u202e" }] } };
const approve = { stage: "approve", sessionId, nonce, evidence: plan };
const verify = { stage: "verify", sessionId, nonce, evidence: { plan, before: frame, after: frame } };

test("reject ambiguous sequences and unexpected task previews", () => {
  const config = { ...target, port: 123, model: "vision", tasks: ["select", "move"] };
  expect(reviewSequence.parse(config).tasks).toEqual(config.tasks);
  for (const tasks of [["one"], ["first", " "], Array(17).fill("move"), ["select", { port: 999 }]])
    expect(reviewSequence.safeParse({ ...config, tasks }).success).toBe(false);
  expect(reviewSequence.safeParse({ ...config, task: "unrelated" }).success).toBe(false);
  const view = reviewer(sessionId, { number: 2, total: 2, task: "move" });
  expect(() => view(share, 110, 36)).toThrow();
});

test("review requires a graphics acknowledgement then a fresh code at each stage", () => {
  const show = reviewer(sessionId);
  for (const message of [share, approve, verify]) {
    const view = show(message, 110, 36);
    expect(view.screen).toContain(png);
    expect(view.screen).not.toContain("\u001b]52;");
    if (message !== share) expect(view.screen).toContain("\\u001b]52;bad\\u0007\\u202e");
    let prompt = "";
    const input = decision(view, line => { prompt = line; });
    expect(() => input(view.code)).toThrow();
    expect(() => input(view.ack + view.code)).toThrow();
    expect(input(view.ack.slice(0, 4))).toBe(false);
    expect(prompt).toBe("");
    expect(input(view.ack.slice(4))).toBe(false);
    expect(prompt).toContain(view.code);
    expect(input(view.code.slice(0, 3))).toBe(false);
    expect(input(view.code.slice(3))).toBe(true);
    expect(JSON.parse(view.reply)).toEqual({ stage: message.stage, nonce, accept: true });
  }
});

test("fail closed on wrong session, stage, result, short viewport or corrupt image", () => {
  expect(() => reviewer("other")(share, 100, 30)).toThrow();
  expect(() => reviewer(sessionId)(approve, 100, 30)).toThrow();
  expect(() => reviewer(sessionId)(share, 80, 15)).toThrow();
  expect(() => reviewer(sessionId)({ ...share, evidence: { ...share.evidence, frame: { ...frame, data: png + "\u001b" } } }, 100, 30)).toThrow();
  const show = reviewer(sessionId);
  show(share, 100, 30); show(approve, 100, 30);
  expect(() => show({ ...verify, evidence: { ...verify.evidence, after: { ...frame, windowId: "other" } } }, 100, 30)).toThrow();
});
