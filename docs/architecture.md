# Native application architecture

[العربية](ar/architecture.md)

The broker accepts owner-only RPC, MCP and CLI clients. Discovery reads installed
registrations and current-user metadata. `native.open` accepts an exact registered
applicationId and an explicit visible numbered workspace, not arbitrary arguments.

Original browser, terminal, interpreter and vendor-wrapper registrations use their
normal executable recipe, owner environment, working directory and profile. A
Terminal=true entry uses xdg-terminal-exec where installed, with original Ptyxis,
Konsole or GNOME Terminal registrations as supported fallbacks. No private desktop,
browser viewer, copied profile or generic browser automation route exists.

The launch helper records its PID/start identity and uses an owner-lifetime
application scope. The normal startup environment also carries a unique
activation token. The plugin observes the actual Wayland activation request and
binds that token to its surface, without treating it as authorization to focus.
The plugin prepares a placement ticket and binds the helper's exact process
generation before releasing it to execute the original application. The plugin
applies initial rules to the first verified top-level in that scope. The worker
confirms the receipt against the mapped window's identity, workspace and geometry.
Forwarded windows, shared D-Bus windows and windows with incomplete placement
evidence remain candidates for inspection. Reuse the same request ID after
uncertain delivery. See the [desktop opening contract](desktop-only.md).

Native handoff verifies the loaded plugin source and running compositor ABI.
It grants the selected window's entire Wayland client. The native default permits
ordinary actions; an owner can explicitly narrow it. Copy and paste use the
ordinary shared system clipboard and PRIMARY selection. Owner focus, hover and workspace changes never end, block or pause the
lease: agent input is client-local and does not go through the seat. Real key,
button or wheel input delivered to the client pauses agent input for about two
seconds after the last such event, then it resumes by itself. Claims never
change owner focus or physical pointer coordinates. Lease loss is distinct from window disappearance: inspect
native candidates before concluding that a normal close request succeeded.

Input coordinates and capture account for client surface geometry. A render-only
agent pointer and full monitor frame with a numbered workspace label show active control, hide on pause and
return on resume. A short click ring marks actual input; only the latest
interaction pointer is drawn on each monitor. A new cross-client portal dialog
with a verified compositor parent follows the controlled workspace before
mapping, with placement only. Input requires its own exact handoff. Existing
unrelated dialogs are preserved. Only the first verified top-level of a fresh
launch receives requested geometry. Verified child windows retain their own
dimensions. Toolkit constraints can change the actual size. Observe and verify
actual geometry. `close-window` requests exact normal closure. Stop hands control
back and leaves applications open. No shared application process is killed.

## Current execution path

![Original applications in one desktop session](images/native-workspaces.svg)

The illustration is a diagram, not a screenshot or live demonstration.

```mermaid
flowchart TD
    Agent[Agent via MCP or CLI] --> Broker[Orbit broker]
    Broker --> Registration[Original installed registration]
    Registration --> Launch[Normal owner launch]
    Launch --> Identity{Window identity and placement evidence}
    Identity -->|Matching receipt and actual sample| Placement[Numbered workspace and measured floating size]
    Identity -->|Incomplete evidence| Candidate[Candidate for inspection]
    Placement --> Handoff[Exact client handoff]
    Candidate --> Inspection[Inspect before explicit handoff]
    Inspection --> Handoff
    Handoff --> Plugin[Loaded source and compositor ABI verification]
    Plugin --> Actions[Input, shared clipboard, capture and visible pointer]
    Actions --> Close[Exact normal close or handback]
```

Fedora/Hyprland has actual local measurements. Other compositor/platform native
adapters and XWayland control are not implemented. Metadata and installation
contracts do not establish desktop acceptance. See [support tiers](support-tiers.md)
and [current native acceptance](acceptance.md). Historical incident
reports remain evidence, not a permanent static ban.
