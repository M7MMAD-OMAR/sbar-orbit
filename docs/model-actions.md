# Computer turns in a Bun host

For 2 to 16 tasks on one target, run `bun scripts/review-terminal.ts --sequence /path/to/request.json`. Replace `"task":"..."` with `"tasks":["Select the first layer","Select the next layer"]`. The client validates the full list first, then sends only the current task. Check the task number and instructions on every preview. The next task is sent only after the preceding verification receipt. Esc at the next share prompt prevents that disclosure. The same 120 second limit covers all tasks.

## Check a local server before sharing a window

Use a trusted server you already run. Set `ORBIT_CONVERSATION_ID` to the active thread and replace port 8080 with its actual port. These commands do not scan ports, open windows, contact the broker or download models. A server may load weights when asked to infer.

```sh
printf '%s\n' '{"port":8080}' | bin/sbar-orbit vision list -
printf '%s\n' '{"port":8080,"model":"your-model-id"}' | bin/sbar-orbit vision check -
```

`list` requests `GET /v1/models` once on IPv4 loopback. It returns unique IDs, not a claim that those models can see images. The list must fit 64 KiB and contain at most 512 conventional ASCII identifiers. You can skip listing if you already know the ID.

`check` sends three synthetic 480 x 320 PNGs sequentially through the same guide protocol, each with a 30 second HTTP deadline. It asks for the center of a red square on white. `hits` counts points inside the 64 x 64 target; `samples` shows each pixel error and elapsed milliseconds. `medianMs` includes HTTP, server processing and parsing, but not CLI startup, chart generation or desktop capture. The first sample may include model loading. A successful command can report zero hits. Invalid replies stop the check. This is a compatibility check, not a desktop performance benchmark or permission to automate.

For all local chat requests, a returned model ID must match the requested ID exactly. Use the canonical name if the server resolves aliases. Each check sample includes `reportedModel`, or `null` if the server omitted it. This is a server assertion, not proof of which weights ran.

## Compare selected models without a window

```sh
printf '%s\n' '{"port":8080,"models":["model-a","model-b"]}' | bin/sbar-orbit vision compare -
```

Choose 2 to 6 distinct IDs using the same syntax as `list`. Orbit checks only these models, one at a time in input order, on the same loopback server. Each gets the same three charts (up to 18 requests, 30 seconds each). Model loading, caching and test order can affect times.

`results` preserves input order. An invalid reply, mismatched model ID or server failure ends that candidate as `failed`. A valid run with any missed target is `miss`. Three hits without model ID confirmation on every response is `unconfirmed`. Only `eligible` models, with three confirmed hits, compete. `recommendedModel` is the ID with the lowest median latency among them (first in a tie), or `null` if none qualified. Check this field even on a successful exit. No settings are changed and no guidance starts automatically.

For `vision list|check|compare` and both `guide` modes, Orbit rechecks conversation usage roughly every 50 ms during active requests. Observed off or unreadable state aborts the pending local HTTP request, suppresses its result and prevents subsequent requests. This does not retract sent data, guarantee the server stops computing, or interrupt an idle stdin read. A brief off/on between checks can go unnoticed. Session pause and stop are separate from conversation usage.

## Native Ollama

Set `protocol` to `ollama` in `vision list`, `vision check`, `vision compare`, `guide --share-window` or the first `guide --share-stream` document. Omitting it or choosing `openai` keeps the OpenAI-compatible paths above. The protocol stays fixed throughout a stream. Orbit never probes a second route on failure.

```sh
printf '%s\n' '{"protocol":"ollama","port":11434}' | bin/sbar-orbit vision list -
printf '%s\n' '{"protocol":"ollama","port":11434,"model":"your-model:tag"}' | bin/sbar-orbit vision check -
```

Use the exact name from `GET /api/tags`. Native `POST /api/chat` sends raw base64 PNG in `images`, with `stream:false`, JSON format and temperature 0. It requires the matching model, `done:true`, `done_reason:"stop"` and a valid assistant response. Guidance accepts only a point. For input use the verified review bridge below. A local Ollama server can forward data to cloud models. Verify the server and use local weights before sharing private images.

## Repeated points without relaunching the CLI

Use `guide --share-stream -` only from a trusted host that controls stdin. Each newline-terminated UTF-8 JSON request authorizes one new full window image and its task text. Do not connect a model or untrusted writer directly to this pipe. The first line is the one-shot document plus `count` (1 to 64, including the first task). Further lines can only specify `task`. The conversation, session, window, model, endpoint and timeout stay fixed.

```sh
ORBIT_CONVERSATION_ID='your-thread' bin/sbar-orbit guide --share-stream - <<'JSON'
{"sessionId":"your-session-uuid","appId":"your-32-hex-app-id","windowId":"your-32-hex-window-id","port":8080,"model":"your-local-vision-model","count":2,"task":"Locate Save"}
{"task":"Locate Print"}
JSON
```

Send one line and wait for its JSON reply before sending the next. No images are cached between requests. Each line is limited to 65536 bytes excluding LF. The process exits after `count` replies without reading further tasks. Invalid input, early EOF, observed conversation off or any failed turn ends the stream with nonzero status and an error on stderr. Prior replies remain valid for their respective captures only. There is no idle timeout: close the pipe when done. Closing stdin does not cancel already submitted lines, and host permission must be current for each line.


## Ask for one point from the CLI

From a checkout, use the same conversation that owns the acknowledged session. Replace all placeholders with your own identifiers and trusted local server settings. `--share-window` authorizes sending **one full window image and the task text** to that listener. Do not pass untrusted model output as this document.

```sh
ORBIT_CONVERSATION_ID='your-thread' bin/sbar-orbit guide --share-window - <<'JSON'
{
  "sessionId": "your-session-uuid",
  "appId": "your-32-hex-app-id",
  "windowId": "your-32-hex-window-id",
  "port": 8080,
  "model": "your-local-vision-model",
  "task": "Locate the Save icon"
}
JSON
```

The CLI requires a running session with observation explicitly allowed and a worker that acknowledges passive capture (`passive-v1`, cursor refresh omitted). It will not fall back to a state-changing read. Guidance requires 1:1 pixels. If the owner pauses or stops while capture is pending in the broker, that capture is discarded even if the session resumes. During inference the CLI checks that the same session is active, authorized for observation and uninterrupted since capture. It waits 75 ms between checks, with at most one outstanding, and always checks again before delivering a successful hint. An observed pause (even followed by resume), stop, broker refusal or failed check (1500 ms timeout) aborts pending model HTTP and suppresses the point. Checks do not capture again. The generation stays between CLI and broker. Older brokers without this handshake cannot serve guidance. Disconnecting cannot guarantee the model stops computing, revoke a frame, detect pixel changes or cover interruptions after the final broker check.

Read `result.point.x` and `result.point.y` as pixels from the top left of that capture. Output includes the target IDs, width, height and capture time, not the PNG. This command cannot click, launch or save the image. It rejects owner mode. Turning conversation usage off before the sharing check blocks transmission; off observed after transmission suppresses output but cannot retract the image. A point may become stale if the window changes.

## Local vision over Chat Completions

Use a trusted local multimodal server accepting an image data URL at `POST http://127.0.0.1:<port>/v1/chat/completions`. Choose the port and model in trusted host code. Verify who owns the listener and whether it logs or forwards requests before sharing. Loopback alone does not authenticate a server or prevent it using the cloud. No API key, redirect or automatic retry is used.

```ts
import { localVisionTurn } from "./src/local-vision";

const config = { port, model, task: "Locate the Save icon" };
const hint = await localVisionTurn(client, target, signal, config, askToShare, { mode: "guide" });
if (hint.mode === "guide") drawHintOnCopy(hint.frame, hint.point);

// Only on a separate explicit request. See durable replay protection below.
const result = await localVisionTurn(client, target, signal, { ...config, task: "Click Save" },
  askToShare, { mode: "act", store: storePath, approve: reviewExactPlan });
```

`askToShare(source, signal)` gets the target frame, mode, port, task, timeout and model. Show the user what will be sent. Both callbacks must return promises resolving to true for approval and should dismiss their UI on abort. A hint is relative to the captured frame only, not a live overlay. Action mode asks for fresh consent, records a unique completion ID before approval, checks the frame again and returns local readback without sending it to the model.

The server must return one non-streaming `chat.completion` choice with `finish_reason: "stop"` and plain JSON assistant content. Guidance accepts only integer `{x,y}` within the image. Action mode accepts `{"actions":[...]}` with 1 to 16 moves, left clicks or typing actions in the OpenAI format below. The response body limit is 64 KiB and the HTTP deadline defaults to 30 seconds (`timeoutMs`, maximum 120000). Repeated IDs block execution even across local models sharing the ledger.

## Review visually in a private Kitty terminal (experimental)

From a trusted local Kitty window that no agent can read or operate, run `bun scripts/review-terminal.ts /path/to/request.json` from the checkout. Use the bridge environment and one request object described below. No model should launch this command or control the terminal. Do not use terminal recording, multiplexers, remote control or shared panes. The TTY check is not authentication.

Use a large window (try 120 columns and 40 rows). Inspect the target, task, endpoint and full image before sharing, then the exact action on that image before dispatch, then the resulting image before confirming success. The client waits for Kitty graphics acknowledgement and a fresh 4-digit code at each stage. Type the code without Enter. Press Esc to cancel. Resizing, unexpected input, a missing acknowledgement or the 120 second bridge deadline prevents completion. Cancellation does not retract submitted input. Inspect the app before retrying.

Images are scaled previews. Text uses ASCII JSON escapes for non-ASCII characters and control codes. Cancel if anything is unclear or cropped. The terminal client never starts a listener or writes screenshots to files. Protocol tests emulate Kitty replies in a pseudo-terminal, not real graphics rendering.

## Run the one-shot local review bridge

From a trusted checkout, spawn `bun scripts/review-local.ts` with private stdin, stdout and stderr pipes. Both stdin and stdout must be noninteractive. This is a trusted host protocol, not a tool to hand to a model. Use an existing isolated session with no other writer. Set `ORBIT_CONVERSATION_ID`, `ORBIT_SESSION_ID`, absolute `ORBIT_SOCKET` and absolute `ORBIT_CLAIMS_DIR` (provision once with `initializeProviderClaims` as below). Use the same absolute `ORBIT_USAGE_DIR` as the host if overriding the default. No owner credentials.

Write one UTF-8 JSON line (LF, at most 65536 bytes per input document):

```json
{"appId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","windowId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","port":8080,"model":"your-local-vision-model","task":"Select the Layers tab"}
```

For native Ollama add `"protocol":"ollama"`, set `port` to the actual listener (normally `11434`) and specify the exact model tag. Use a vision model and server with JSON schema support. Without `protocol` the bridge uses OpenAI-compatible Chat Completions.

Ollama has no completion ID. For each verified input request Orbit sends a fresh public `turn` challenge in the schema and prompt. The assistant must echo it with one action, or an empty array to abstain. Orbit rejects stale or missing challenges and records the challenge in the durable claim store before approval. This rejects a replayed reply, not a server that rewrites it with a new challenge. The challenge is not a user approval. The library requires `verify` for native Ollama input.

Read complete JSON lines from stdout. Each challenge contains `stage`, `sessionId`, `nonce` and `evidence`. Handle them in order:

1. `share`: show the local endpoint, task and original window frame. Confirm the listener is trusted before sending that PNG and task to the selected loopback endpoint. A local listener can forward data elsewhere.
2. `approve`: show the exact plan on the original frame, including coordinates or all proposed text. Treat every model string as untrusted data. Approval permits one action after a matching recheck.
3. `verify`: compare `before`, `after` and `plan` against the intended outcome. Return true only if independently confirmed. Input may already have happened.

For each stage reply with `{"stage":"share","nonce":"<received nonce>","accept":true}` using the actual stage and fresh nonce. Decline with `false` or close stdin. Never auto-accept, log frames or route these pipes to an agent. Only `verified` with the matching plan request ID and exit 0 confirms completion. A refusal, stale nonce, usage off, missing reply or timeout (120 seconds overall) cannot undo input. Inspect before retrying. Use owner pause/stop for in-flight work. The bridge does not open apps, manage workspace isolation or expose a listener. See `tests/review-local.test.ts` for a synthetic pipe client.

### Reuse the bridge for short sessions

For a private host handling multiple actions, launch `bun scripts/review-local.ts --stream`. Include `"count":2` (1 to 16) alongside the normal first request fields. After the first matching `verified` receipt, send one new line such as `{"task":"Select the next layer"}`. Only the task can change. Repeat until the declared count is reached. Wait for each receipt before requesting another turn. The terminal client uses one-shot mode unless explicitly launched with `--sequence`.

The same session, target, model, endpoint and generation stay pinned. Every turn starts with a new observation and requires three new decisions. There is no batch approval. A refusal, expired conversation, observed generation change or invalid follow-up ends the stream. The original 120 second deadline covers the entire stream including idle time. Require every matching receipt and exit 0 for overall success. An incomplete stream does not roll back previous actions.

Use a matching broker build. The private host calls the session socket directly as an adapter. It requests passive frames and checks session continuity before and after decisions and on a 75 ms timer. An owner pause invalidates the review even after resume with identical pixels. The broker checks both `capture.reviewGeneration` and `capture.inputRevision` before dispatch. A competing Orbit input in the same session invalidates the pending approval, even if delivery fails or the pixels look identical. This does not detect input outside the broker. Older brokers without both fields cannot run the reviewed action. Start a fresh review after interruption. This check is not a lock on pixels or a way to undo actions that already reached the application.

## Require a verified result after one action

For input that needs a checked outcome, use `beginVerifiedTurn` instead of `beginComputerTurn`. The trusted host defines the expected result before asking the model. For example, after clicking a tab, check whether its panel is visible in the new image. A receipt, any pixel change, or a model claiming success is not proof.

```ts
import { beginVerifiedTurn } from "./src/computer-turn";
import { executeStoredResponse } from "./src/provider-claims";

// Host functions: check the specific expected UI state locally and ask before sharing.
const verify = async ({ before, after, plan }, signal) =>
  confirmExpectedPanel(before.data, after.data, plan, signal);
const turn = await beginVerifiedTurn(client, target, signal, verify);
const response = await authorizeAndRequestProposal(turn.frame, signal);
const result = await executeStoredResponse(storePath, turn, provider, response, reviewExactPlan);
```

The same gate is available to local Chat Completions by adding `verify` to the `mode: "act"` options. Verified turns reject batches and screenshot-only proposals before review. They still require exact approval and a matching pre-dispatch image. After successful receipts, the verifier gets the original and returned frames, a separate copy of the approved plan and the cancellation signal. Only a strict `true` releases the result. It never sends the readback to the model automatically.

Use a timeout signal and dismiss host prompts on abort. Cancellation stops waiting for a pending review or verdict, not the callback itself or input already in flight. A late render, failing verifier, missing frame or cancellation can leave the outcome unknown. Do not retry input. Inspect the app first. A claimed response stays spent. For unchecked batches the host still owns all postcondition checks.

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

## Consume a provider response

For an authenticated, non-streaming response to the exact image in this turn, use this instead of calling `turn.execute` directly:

```ts
import { executeStoredResponse } from "./src/provider-claims";

const { binding, frame, block } = await executeStoredResponse(
  storePath, turn, provider, response, reviewExactPlan,
);
```

The host chooses `provider` (`openai` or `anthropic`), verifies the endpoint, model and conversation, and must authorize sharing each image separately. `claimOnce` must atomically record `{provider, responseId, callId, requestId}` against the outstanding request and return true only once per provider call, across retries and restarts. Never infer authority from response IDs. Invalid responses consume the turn. A claim stays spent even if approval or readback fails.

The [Responses](https://raw.githubusercontent.com/openai/openai-node/master/src/resources/responses/responses.ts) subset requires one completed `computer_call`, an empty `pending_safety_checks` list and either `action` or `actions`. Only reasoning items may accompany it. The [Messages](https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/src/anthropic/types/beta/beta_message.py) subset requires `tool_use` as stop reason and one direct [computer tool block](https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/src/anthropic/types/beta/beta_tool_use_block.py), optionally alongside text or thinking. Other tool calls and pending checks are refused, not acknowledged.

`block` is one OpenAI input item or one Anthropic [tool result](https://raw.githubusercontent.com/anthropics/anthropic-sdk-python/main/src/anthropic/types/beta/beta_tool_result_block_param.py) for the next user message. Preserve provider history as required. This API does not open network connections to providers, transmit results, or audit the semantic safety of an action.

## Durable replay protection

The local entry point supplies `claimOnce` to the lower-level `executeProviderResponse` API. A duplicate rejects with `Unclaimed provider call`; lock contention throws `SQLITE_BUSY` instead of queuing behind another writer. Interrupted first-time setup requires manual inspection, never automatic reinitialization.

During trusted setup only, call `initializeProviderClaims(storePath)` from `src/provider-claims.ts` once. Use an absolute canonical **new directory** under an existing private owner directory on a local filesystem, not a temporary folder. Keep the path stable across host processes, sessions and restarts. On Windows enforce private access through the parent ACL. Never accept paths from the model.

The SQLite ledger stores only SHA-256 digests. A transaction rejects a repeated host request or a repeated provider-scoped response or call. Busy, missing, unsafe or broken storage must stop the turn. Do not retry writes, initialize a replacement, prune the database or roll it back to an earlier backup: lost history removes replay protection. This assumes trusted host code and storage, not protection from the local account modifying its own files. Different IDs for the same proposed action are not duplicates.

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
