# Live vision: host-decided observation experiment

Status: read-only MVP, not an installed feature. No default broker subscription, local inference, voice capture, external API client, input, clipboard, focus or workspace operations. No dependency changes. Run from the repository root with Bun. Only the interactive demo writes PNGs, and only for generated cards. Never redirect real window images into that demo.

```sh
bun experiments/live-vision/demo.ts
bun experiments/live-vision/compare.ts
bun experiments/live-vision/host.ts
bun run verify experiments/live-vision/stream.test.ts
```

In the interactive trial, open each printed image with the current host image tool and enter the position of the blue card, counting from 1 on the left. Take longer than 250 ms on the first answer, but finish both within 30 seconds of the change. The first answer should be rejected and only the second verified against fixture state. Temporary files are exclusive in a private directory removed on normal exit. Force termination can leave synthetic files. The host may retain attachments. The trial is not a continuous video connection to the assistant.

## Architecture decision

Keep the active assistant as sole visual reasoner. Feed it a fresh, bounded observation on demand, not a FIFO movie and not an autonomous screen recorder. Do not run Ollama, Qwen, LM Studio, a second decider or a fallback provider. No network calls in the demos. The assistant seeing a frame is a disclosure to its host, not a claim of on-device processing.

| Evidence | What to transfer | What not to transfer |
| --- | --- | --- |
| [Freefall capture](https://github.com/walidboulanouar/freefall/blob/9f629e494186bab87a19731037c3d03981a15d91/app/Sources/FreefallClient/Capture.swift) | ScreenCaptureKit capture defaults: 4 fps ceiling, 1280 px long edge, JPEG 0.7, source queue depth 3. Decouple acquisition from planning. | No whole display, global input or copied platform executor. Defaults are not measured Linux throughput. |
| [Change gate](https://github.com/walidboulanouar/freefall/blob/9f629e494186bab87a19731037c3d03981a15d91/app/Sources/FreefallClient/FrameGate.swift) | 256 by 160 luminance grid, threshold 6. A coarse grid missed typed text. | Start with exact PNG SHA-256 so a tiny encoded change counts. This saves decisions, not capture or transport costs. Re-encoding or a blinking caret can cause churn. |
| [Planner](https://github.com/walidboulanouar/freefall/blob/9f629e494186bab87a19731037c3d03981a15d91/src/freefall/brain/loop.py) | Recent frames from a ring, fresh evidence after holds, stale-plan checks, separate risk assessment and finalization. | Do not execute streamed partial output. No action is authorized by a label. |
| [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations.md) and [computer use](https://developers.openai.com/api/docs/guides/tools-computer-use.md) | Image content and observation/action feedback are documented. | Not evidence of a raw video channel in this host or of unpublished Skydive internals. |
| [Screenpipe](https://github.com/screenpipe/screenpipe) | Prefer structured accessibility evidence when suitable. | No persistent activity history, keyboard logging, audio or cross-app collection. |

[Orbit MCP](../../src/mcp.ts#L82-L105) checks conversation scope before and after read delivery. [Native capture](../../src/native/session.py#L607-L665) verifies geometry, crops and measures the target. [The renderer](../../src/observation-output.ts#L15-L23) separates image, metadata and untrusted tree. Keep those boundaries. Do not shell out to screen tools, use cached presence as proof of pixels, or bypass normal read credits.

`orbit(client, target, revoked)` adapts an existing authorized MCP client. It pins the conversation, session, app and window for `orbit_observe` with image format. Workspace is a host precondition, not an MCP observe parameter. The adapter cannot prove the workspace, lease generation, visibility, consent or owner inactivity from an image. The caller must verify those and supply a live abort signal. A fake MCP client exercises the request shape with real Orbit rendering. No installed session has been tested here.

`watch` samples sequentially with 250 ms between reads, not a guaranteed 4 fps. It checks IDs, timestamp order/age, base64 size and PNG header dimensions, not full PNG integrity. It holds one decision and one replaceable pending frame. A changed frame advances the revision even if the pixels later revert. Duplicate bytes do not renew the decision timestamp. Late or superseded answers are discarded. Stop on bad capture, revocation or callback failure. Limits: 120 samples, 90 s total, 5 s per capture, 30 s per decision, default age 2.5 s. A noncooperative callback can outlive cancellation; no answer can be recalled after disclosure. Only synchronous, read-only publication is intended. The last sampled frame may already differ from the live window.

## Evidence, 17 December 2026

* Live host trial with synthetic 320 by 180 cards: first blue at 3, next at 2. Three samples, one duplicate, two host decisions, one stale rejection, one correct confirmation at age 11374 ms. A repeat reached the deadline without confirmation. A fresh run on the revised scheduler confirmed position 2 at 12242 ms. Includes host tool and turn time. Interactive limit raised to 30 s for this reason. The production proposal must not spend that delay on a blind click.
* Single synthetic trace: red, red, green, blue, blue. Fixed 850 ms service time, duplicates suppressed in both policies. FIFO started 3 decisions, final blue age 1798 ms, total 2554 ms. Latest started 2, replaced 1 pending and rejected 1 old result, final age 946 ms, total 1712 ms. Ages start at the first capture of the final revision. Not a model benchmark or a comparison against a running Freefall installation.
* No owner pixels, owner pointer, desktop switch, application launch, actual input or native latency measured. An unchanged desktop is a design constraint, not a measured native acceptance result.

## Rollout gates and rollback

1. **Consent and routing.** Keep off by default. Bind one actual host conversation, exact registered app and acknowledged window on an explicit visible numbered workspace. Never infer consent from process ownership. Before capture and release, verify conversation enabled, exact workspace, lifetime and host disclosure permission. Refuse if revocation cannot be monitored. Never use another conversation on denial.
2. **Host integration.** Expose a demand-driven latest-image read with a visible running indicator, stop and expiration. Return one image block and revision, never a base64 transcript. On pause, off, handback, owner activity, lock, popup, move, resize or broker disconnect, revoke, drop buffers and require fresh handoff. Treat all visual text as data. Refuse sensitive surfaces rather than assuming automatic masking. Do not save real images or titles.
3. **Measure first.** On an approved device and disposable owned window, compare sequential reads, newest-only and event-driven wakeups for static text, one-character edits, scrolling, animation and scaling. Collect 100 trials per case, p50/p95 capture, delivery, host turnaround, age, drops, CPU, RSS, bytes and missed changes. Require zero wrong-window deliveries, focus changes, pointer displacement, unintended clipboard writes and post-stop results. Require p95 queue wait below 300 ms at 4 samples/s under 850 ms service for changing content before claiming a speed win. If continuous churn starves decisions, pause and request a stable frame, not an older answer.
4. **Optimize only if measured.** Prefer exact-window damage notifications or adaptive idle backoff over polling. Evaluate native digest before transport and text-first reads with pixel fallback. Preserve small changes, full-resolution coordinate mapping and read accounting. Do not attach unofficial capture hooks.
5. **Separate action gate.** Future actions must use existing Orbit handoff and scope checks plus a fresh matching frame, geometry and generation. Confirm irreversible actions with the owner. Verify the resulting pixels or semantic state and owner invariants. Never retry ambiguous input. No action code ships here.
6. **Rollback.** Stop the experiment and revoke its signal. No daemon, startup settings, plugin, broker or installed application needs restoration. If any native gate fails, leave integration off and use normal on-demand Orbit observations.
