# Original application contract

[العربية](ar/desktop-only.md)

For ordinary web tasks, prefer the AI host's built-in browser or its normal web
tools. Orbit provides native desktop application control, not a browser-specific
session backend. Use Orbit for original installed desktop application tasks. Use
the owner's normal browser or personal profile through Orbit only when the owner
explicitly requests that browser or profile. Original browser and terminal
registrations remain supported; this routing preference is not a category ban.
Never copy profiles or create a hidden substitute desktop.

Orbit opens original installed applications on a numbered Hyprland workspace on
Linux, preserving their registered launcher, HOME, configuration and normal
process lifetime. Browser and terminal registrations are accepted. Hidden
substitute desktops, copied profiles and browser viewers are absent.
Caller-supplied arbitrary commands are outside the registered API.

## Conversation identity

CLI and MCP adapters use the first defined invocation environment value among
`ORBIT_CONVERSATION_ID`, `T3CODE_THREAD_ID`, `CODEX_THREAD_ID`, and
`HERMES_SESSION_ID`. Invalid explicit values refuse without falling through.
All transports use the same exact ID for caller ownership and usage preferences.

Some hosts launch shared MCP processes without a thread environment. Every
Orbit MCP tool therefore accepts optional `conversationId`: pass the actual
host conversation ID on every call, including status, usage, cleanup, retries
and reconnects. The adapter resolves identity and off checks once per call and
removes this field before dispatching native operation parameters. Concurrent
calls do not change each other's scope. A supplied ID cannot replace an existing
fixed adapter identity. A connection-local off still blocks explicitly scoped
work. Do not store a thread ID in global host configuration.

After updating an adapter, the host must reload its existing MCP connection to
discover the new schemas. The installed CLI remains usable with the actual ID
set in `ORBIT_CONVERSATION_ID`; check the existing MCP connection's usage status
first, then check CLI usage for the actual conversation. Honor off in either
scope, since a connection-local off is not visible to the CLI. This is
the same scope, not permission to bypass off. No broker restart is needed for
the adapter repair. Missing-identity opening preflight errors from the updated
adapter explicitly report not-delivered and direct the caller to correct its
identity with the same requestId.

Discover an exact applicationId, then open with an optional workspace and window
dimensions. If workspace is omitted, Orbit selects the lowest empty, undisplayed
workspace from 1 to 10; an explicit destination must also be empty and
undisplayed. Opening does not automatically present it. See the [CLI guide](cli.md)
for reservation limits and request IDs. The window is requested floating and
centered, default 960 by 640 logical pixels, fitted to the monitor work area.
Return actual geometry,
including bounded toolkit adjustments. Newly instantiated workspaces are measured
against their actual monitor. A snapshot does not prove continuous placement.

The fresh-launch pre-map protocol requires a registered, prepared ticket and an
exact process generation in the generated application scope before the helper
releases the original executable. Static-rule hooks use Hyprland's FIRST_MAP
phase, because the compositor marks the window mapped before reading its initial
rules. Later rule refresh never reuses that placement authority.

The plugin uses native Wayland peer credentials or, on the pinned Hyprland ABI,
the XRes-derived X11 backend PID. Missing backend identity fails closed. Only the
first fresh top-level receives requested geometry. Verified parented children,
including foreign-client portal dialogs, inherit workspace and no-initial-focus
rules while the exact primary remains on its home workspace. Children retain
their dimensions. Existing and unrelated top-level windows are not selected by
class, executable name or shared Xwayland client PID.

Bound placement survives diagnostic expiry and caller teardown, while the exact
scope and primary lifetime remain valid. Scope replacement, primary unmap or
destroy, actual owner input to the primary or its exact dialog family, and a
successful lease handoff retire it. Retention is bounded to 64 launch tickets;
persistent headless scopes can retain a slot. Receipts remain short-lived and
prove initial rule assignment, not continuing ownership. Successful opening
requires an exact address, stableId and PID placement receipt plus sampled actual
workspace and geometry. Missing receipts and forwarded windows remain candidates;
Orbit does not correct their position after mapping.

This does not reserve an external singleton atomically. Active servers, ambiguous
process inventory and unsupported launchers are refused before launch, and the
helper repeats admission immediately before exec. Unreadable process identity is
reported as a no-launch capability refusal, not silently treated as unrelated.
A concurrent singleton starting after the last scan can still receive a forwarded
request. An owner deliberately displaying the requested workspace after dispatch
may see the new window there. Later unparented top-level windows, including a main
window after an unrelated splash, require explicit application-specific handling.
No fixture proves continuous desktop isolation or immutable connection-generation
provenance when a process delegates a display socket and its cached PID is reused.
This is cooperative same-user control, not a hostile-process security boundary.

Initial bounds belong only to an explicit opening request. Handoff, observation,
input, later rule refresh and handback must not resize, float or center an existing
window, or copy its dimensions to siblings and dialogs. New windows with a verified
parent may receive routing only during initial static-rule evaluation. Afterwards,
workspace and geometry remain the owner's or toolkit's choices. Actual input to
an exact routed foreign dialog pauses its owning lease without claiming the whole
portal process. Owner input and explicit pause suppress automatic new-window
routing. Never substitute another profile to obtain a success.

Explicit handoff selects an original Wayland client by exact window identity and
requires a prepared native plugin matching current source and running compositor
ABI. Native sessions default to autonomous actions with all local action classes
allowed. The owner selects full or protected action settings. Actual OS permissions
and target identity remain real prerequisites. Session stop returns control and
leaves the application running.

Observe actual application effects after redraw. A successful protocol reply does
not prove an edit, save, menu operation, account state or visible cursor. Root
window captures may not establish child dialog or popup behavior. Each complete
workflow needs application-state evidence. Historical incidents are diagnostic
records, not permanent category bans.

Respect explicit conversation off and preserve other owner work. Test only exact
newly created windows at bounded floating sizes and close them normally afterward.
Do not force-discard existing unsaved work or kill a shared application process.
Other Linux compositors, XWayland input, Windows and macOS native control need
separate adapters and real acceptance. Discovery and installation are not control.

Native application handoff uses the ordinary shared system clipboard and PRIMARY
selection. Copying can replace the person's current selection, just as normal
application use does. There is no private clipboard namespace or clipboard-owner
category refusal. This is cooperative same-user control, not a security sandbox.

The shared clipboard is bidirectional. Active leased clients receive the current
clipboard and PRIMARY selection, including later owner copies or text highlights,
even while unfocused. Their Copy actions can replace those same owner selections.
Pause stops agent actions, new lease broadcasts and the lease's unfocused
selection-write exception. Resume refreshes the current shared selections.
Pause does not revoke ordinary OS clipboard access or previously offered data;
this is not a clipboard privacy boundary.

Text not representable by the native direct-stroke implementation and current
keymap is refused with `TEXT_UNSUPPORTED`
before any clipboard fallback or paste key. Orbit does not temporarily replace and
restore the shared selection: the available clipboard helpers cannot atomically
prove ownership or preserve a newer owner copy. Typeable text and explicit
application Copy/Paste key actions retain their ordinary shared-clipboard behavior.
This is a capability limitation, not clipboard isolation or a language ban.

## After the compositor restarts

A host plan and a loaded plugin belong to one compositor instance, so a Hyprland
restart makes them stale. `sbar-orbit native-refresh` renews both: it re-stages the
recorded plugin build when the compositor ABI, commit and version still match, loads it,
and swaps the `current` plan atomically. The owner's control directory, with its mode
and action log, is kept and never rewritten. A changed ABI stops with a rebuild
instruction instead of loading a mismatched binary. Record the build once with
`native-refresh --plugin-manifest ABSOLUTE_PRIVATE_JSON`; the autostart entry then runs
`native-refresh --if-configured` at each desktop start, and every new worker binds the
plan `current` points to, so a running broker needs no restart.

The broker also runs `native-refresh --if-configured` itself before a native request when only the
compositor restarted, and refuses early with the exact mismatch when it cannot repair it (an upgraded
compositor needs a rebuilt plugin, an upgraded but not restarted one needs a new login). Check
agreement at any time with `sbar-orbit native-check`; see [diagnostics](diagnostics.md#native-control-does-not-work-start-here).
