import { z } from "zod";
import type { beginComputerTurn } from "./computer-turn";

type Turn = Awaited<ReturnType<typeof beginComputerTurn>>;
type Provider = "openai" | "anthropic";
type Binding = Readonly<{ provider: Provider; responseId: string; callId: string; requestId: string }>;
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,256}$/);
const action = z.record(z.string(), z.unknown());
const openAI = z.object({
  id, object: z.literal("response"), status: z.literal("completed"), error: z.null().optional(),
  incomplete_details: z.null().optional(),
  output: z.array(z.union([
    z.object({ type: z.literal("reasoning") }),
    z.object({ type: z.literal("computer_call"), id, call_id: id, status: z.literal("completed"),
      pending_safety_checks: z.tuple([]), action: action.optional(), actions: z.array(action).min(1).max(16).optional() }),
  ])),
});
const anthropic = z.object({
  id, type: z.literal("message"), role: z.literal("assistant"), stop_reason: z.literal("tool_use"),
  stop_details: z.null().optional(),
  content: z.array(z.union([
    z.object({ type: z.enum(["text", "thinking", "redacted_thinking"]) }),
    z.object({ type: z.literal("tool_use"), id, name: z.literal("computer"), input: action,
      caller: z.object({ type: z.literal("direct") }).nullish(), toolset_name: z.null().optional() }),
  ])),
});

function decode(provider: Provider, raw: unknown) {
  if (provider === "openai") {
    const parsed = openAI.safeParse(raw);
    if (parsed.success) {
      const calls = parsed.data.output.filter(item => item.type === "computer_call");
      const call = calls[0];
      if (calls.length === 1 && call && !!call.action !== !!call.actions)
        return { responseId: parsed.data.id, callId: call.call_id, payload: { provider, actions: call.actions ?? [call.action] } };
    }
  } else if (provider === "anthropic") {
    const parsed = anthropic.safeParse(raw);
    if (parsed.success) {
      const calls = parsed.data.content.filter(item => item.type === "tool_use");
      const call = calls[0];
      if (calls.length === 1 && call)
        return { responseId: parsed.data.id, callId: call.id, payload: { provider, input: call.input } };
    }
  }
  throw new Error("Expected one completed direct computer call with no pending checks");
}

/** Consume a trusted transport response. Never send the returned block automatically. */
export async function executeProviderResponse(turn: Turn, provider: Provider, raw: unknown,
  claim: (binding: Binding) => Promise<boolean>, approve: Parameters<Turn["execute"]>[1]) {
  let decoded: ReturnType<typeof decode>;
  try { decoded = decode(provider, raw); }
  catch (error) { turn.discard(); throw error; }
  const { responseId, callId, payload } = decoded;
  const binding = Object.freeze({ provider, responseId, callId, requestId: turn.requestId });
  const frame = await turn.execute(payload, async plan => {
    if (await claim(binding) !== true) throw new Error("Unclaimed provider call");
    turn.signal.throwIfAborted();
    return approve(plan);
  });
  const block = provider === "openai"
    ? { type: "computer_call_output", call_id: callId,
        output: { type: "computer_screenshot", image_url: `data:image/png;base64,${frame.data}` } } as const
    : { type: "tool_result", tool_use_id: callId,
        content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: frame.data } }] } as const;
  return { binding, frame, block };
}
