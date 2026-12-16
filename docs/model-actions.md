# Planning computer actions in a Bun host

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
