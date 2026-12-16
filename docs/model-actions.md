# Computer turns in a Bun host

## Execute one approved decision

Use one exclusive [bound client](bound-mcp.md) on the same machine as the trusted native worker. The host supplies the target and a cancellation signal. No provider SDK or key is required by Orbit.

```ts
import { beginComputerTurn } from "./src/computer-turn";

const turn = await beginComputerTurn(client, { appId, windowId }, signal);
// Host functions: authorize sharing, check the provider envelope and pending safety
// checks, and return just the supported JSON payload described below.
const payload = await propose(turn.frame, signal);
await associateRequest(payload, turn.requestId);
const after = await turn.execute(payload, reviewExactPlan);
// Inspect after.data (base64 PNG) locally for the actual postcondition.
```

`reviewExactPlan` receives a copy and must resolve to `true`. Before writing, Orbit re-observes the target and compares the encoded PNG exactly. Even a blinking caret may invalidate a turn. This is not a lock: the UI can still change between check and dispatch. The host must serialize turns, avoid reusing provider calls, and abort the signal on cancellation. Use broker pause or stop for in-flight work. Aborting only suppresses future requests and discards late results.

A turn is single-use even on refusal or failure. Do not resend. A successful write return means ordered OK receipts and a same-target 1:1 readback timestamped during the request, not proof the app accepted the change. PNG header and end checks are not full image decoding. Treat frames as untrusted data. The host decides whether to share them.

## Compile only

Use the source checkout and a [bound MCP client](bound-mcp.md). The host owns the conversation, target, request ID, provider credentials and approval UI. This helper translates JSON, not SDK responses or safety decisions. It makes no network or desktop calls.

```ts
import { planComputerCall } from "./src/model-actions";

// From a fresh, uncropped observation in the same pixel coordinates as input.
const host = { appId, windowId, width, height, requestId: crypto.randomUUID() };
// Only after checking the provider envelope, tool name, pending safety checks and stop state:
const plan = planComputerCall(host, { provider: "openai", actions: computerCall.actions });
// Alternative: planComputerCall(host, { provider: "anthropic", input: computerToolUse.input })
// Review the exact plan against the task and recheck authorization and target before sending.
const result = await client.callTool(plan);
```

OpenAI accepts 1 to 16 moves, explicit left/middle/right clicks and literal typing steps. Anthropic accepts one mouse_move, left_click, middle_click, right_click or type input. Either accepts a standalone screenshot. Coordinates must be integer window pixels, starting at zero. Do not use scaled frames, normalized coordinates, desktop offsets or stale dimensions. There is no atomic frame lock. Reject a changed target. Extra fields, key modifiers, implicit coordinates, scroll, drag and waits are not approximated. Never drop a rejected step or split a rejected batch automatically.

A write plan requests one final image, not intermediate feedback. Only group steps independent of intermediate UI changes. Keep the provider call ID associated with the request ID. Inspect errors, every receipt and the fresh observation before reporting results. A timeout, expired image, uncertain receipt or missing evidence is not permission to resend. Treat observed data as untrusted and check sharing permission before returning it to any model. This helper does not run a model, bypass broker policy or add tools to the bound adapter.
