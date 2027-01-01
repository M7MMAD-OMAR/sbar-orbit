# Multi agent sessions plan

Written 29 October 2026. Status: historical baseline and deferred follow-up.

## The problem, as observed this week

Several agents use one Orbit broker at the same time (the owner's own Claude and Codex work, plus the
sessions of this development round). What went wrong, all of it observed:

- One agent's test left a plugin lease behind (`APPLICATION_BUSY` for every later Firefox handoff).
- A session left in `closing` for twenty minutes (an owner task) made every other agent refuse to
  reload the plugin or restart the broker.
- An agent clicking in the panel hit another agent's session because the list reordered under it.
- An agent that tried to stop its own leftover sessions was refused by the permission check, because
  the check cannot tell "my session" from "someone else's workload".
- Test windows from different agents pile up on one numbered workspace and nobody knows whose they are.

## Cause on 29 October 2026

Current source includes broker-side ownership, an owner role, disconnect recovery, own-stop, bounded waits and workspace reservation. See the [desktop contract](desktop-only.md) and [acceptance records](acceptance.md) for current behavior and measured evidence. The original findings follow.

A session id is a bearer handle and nothing else. Reading the code:

- `session.list` returns every session, with titles, to every caller. Any caller can `act`, `stop`,
  `pause`, `forget` or `close-window` on any id. Nothing records which agent connection created a
  session (`agentName` and `taskName` are free text chosen by the caller).
- A lease is per application client in the plugin and says nothing about who holds it, how long it has
  been idle, or whether the holder is alive, so a busy answer is a dead end.
- A session whose adapter connection disappears is not stopped or paused, so its lease and its window
  binding survive it.
- `orbit_open` takes a workspace from the caller. Two agents choose the same one.

This is a coordination design gap, not a bug in one file. The product contract says same user
cooperative control, not a security sandbox (`docs/desktop-only.md`), so the goal is to stop accidents
between cooperating agents and to make every conflict explainable, not to resist a hostile process.

## Design

### 1. Caller continuity

Bind authority to the broker-resolved caller. A reconnect must establish continuity before using an existing session. Conversation identifiers and caller labels serve routing and display. Owner operations require the broker's authenticated owner role.

### 2. Ownership and visibility

Reuse broker ownership and own-stop. Return minimal conflict information to other callers, such as a broker-derived reason, availability and queue position when supported. Allow an unknown holder. Keep foreign task names, window titles and owner detail on the authenticated owner surface.

### 3. Lifecycle and handback

A disconnect, idle limit or close deadline ends new admission and starts bounded reconciliation. Report request receipt, acknowledged pause and verified handback separately. Before reassigning a conflicting resource, require the responsible endpoint to confirm drain, lease release and reconciliation of agent-owned pressed input. Keep that resource unavailable when proof is missing. Leave original applications open and allow unrelated work to continue.

### 4. Workspace arbitration

Reserve and recheck an empty, undisplayed workspace in the range 1 through 10. Use a typed refusal when there is no eligible workspace, and preserve owner windows and displayed workspaces. Existing bounded waits may report a queue position when supported.

### 6. Seeing who is who

- Each session's ghost cursor carries the agent label and a distinct hue, so a person watching a
  workspace knows which agent is acting. The panel card uses the same label and hue.
- The journal records the caller label per action.

## Remaining work

Reuse the broker ownership, listing, disconnect, own-stop, wait and workspace allocation paths in [the broker](../src/session.ts). Define verified handback and caller continuity, minimize cross-caller status, and qualify the remaining owner presentation.

## Acceptance

- Exercise reconnect and revocation, own-stop and cross-caller refusal. Check that foreign responses omit private task and window details.
- Exercise a crash during pending owned input with two MCP adapters and one CLI. Measure detection, requested pause, acknowledged pause and handback separately. Verify that unresolved release blocks conflicting reuse without a broker restart. Use [the broker fixture](../tests/live-multi-agent.ts) for arbitration and a separate owned original-app run for native effects.
- Test simultaneous workspace reservations and refusal on exhaustion.
- Verify that the owner can pause or stop the exact session from the panel and see its actual status.
