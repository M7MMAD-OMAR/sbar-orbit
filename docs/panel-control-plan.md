# Panel control plan

Written 29 October 2026. The original problem and cause below describe the earlier status-only panel.

## Current source and priority

The source includes owner-authenticated pause, resume, stop and forget controls, session detail and journal/report, About and settings. The first follow-up is exact session targeting and truthful operation status. Qualify the rendered behavior separately. See the [panel ingress record](design/multi-view-ingress.md).

## Cause, from the code and git history

This is our regression, not a GTK or platform limit.

1. Until 13 September 2026 the desktop had a real control surface: a viewer (`viewer/`, a web
   page with a session rail, filters, session tools, an Arabic and English switch, a settings
   view, session removal) and a native `desktop/session_window.py`. `docs/viewer-design.md`
   at `189c377^` describes it.
2. Commit `189c377` "Remove browser and private sessions" deleted the viewer and the session
   window, because they were built for browser and private desktop sessions. The control
   surface was collateral: it served native sessions too, but it was bundled with what was
   removed.
3. At that point, what replaced it was three stubs in `desktop/panel.py`. `watch_sessions`, `open_viewer` and
   `open_settings` each only call `set_expanded(True)`. A session card (`Panel.card`) is a flat
   button whose click expands the panel and nothing else.
4. The backend is intact. The broker already answers `session.stop`, `session.pause`,
   `session.resume`, `session.forget`, `session.journal`, `session.control`. The CLI has
   `status`, `doctor`, `diagnostics`, `config`, `usage`. `desktop/orbit_settings.py` is still the single
   schema and validator, searchable in English and Arabic. `src/native/settings.py` has a GTK
   window, but it controls the action journal and approval mode only, not the panel.
5. Updates are designed (`docs/updates.md`: idle lease, serialized activation, health check)
   but have no desktop entry point, and the app version (`package.json` 0.3.3) is shown nowhere.

So: backend complete, front end removed, panel reduced to a status mark.

## Design principles

- One surface, native GTK4 (the contract in `docs/desktop-only.md` forbids a browser viewer
  and hidden substitute desktops, so the old web viewer is not restored).
- The mark stays a mark. Controls live in the expanded panel and in one window opened from it.
- The broker stays the owner of state. The panel calls `session.*` over the existing owner-only
  socket through `desktop/panel_broker.py`; it never writes state itself.
- Bind each interrupting control and its confirmation to the immutable broker session ID and expected state. Revalidate the same target at submission after a list refresh or reconnect. Keep immediate owner pause available. Show receipt, pending handback, verified completion and refusal separately. Stop leaves the original application open.

- Arabic and English, right to left handled with logical properties, Western digits, 12-hour
  time, no guillemets, as in the rest of the project.
- Colour and shape carry state together (working, paused, idle, offline), reusing the panel
  palette and `SURFACE_CSS`, which must keep loading above user priority.

## Follow-up scope

### 1. Session controls on each card

Reuse the owner broker controls through [panel_broker.py](../desktop/panel_broker.py). On refusal, keep the selected card bound to the same session and display the broker result. Show a received request promptly and show a terminal state only when it is verified.

### 2. Session detail and journal

Reuse the existing detail, journal and Copy report path. Clipboard exports must omit account names, document text, personal paths, tokens and raw owner logs under the [diagnostics contract](diagnostics.md).

### 3. About, version and updates

Reuse the [About page](../desktop/panel_about.py). Update and restart require broker-confirmed idle state and resolved handback. Show broker-reported blockers and exact session actions where available. A pending or uncertain stop remains visible and blocks conflicting reuse. See the [update contract](updates.md).

### 4. Settings inside the panel

Reuse the [settings page](../desktop/panel_settings.py) and its existing schema. Define any remaining settings work independently of the session control fixes.

### 5. Features worth adding once the surface exists

- Hover and drag status in the panel (from the cursor work: held button indicator, release now).
- Per session action policy: protected or full mode, switchable from the card.
- Workspace switcher: show which numbered workspace a session works on and present it on an
  unfocused monitor through `native-present` with an explicit monitor choice.
- Conversation and project names on cards (`session.create` already accepts them).
- Latency readout per session from the settled capture fields (`waitedMs`, `settled`), so the
  speed work is visible instead of claimed.
- Notifications: finished, blocked, needs owner input.

## Order and ownership

Make exact session targeting and lifecycle feedback changes in [the panel](../desktop/panel.py) and its existing broker path first. Treat broader update and settings work as separate increments.

## Acceptance

- Exercise reordered and replaced rows, stale confirmations, reconnect, refused and partial stops, and a session becoming active during update admission. Reuse [the broker fixture](../tests/panel-broker.test.ts).
- Show request receipt within one normal poll interval. Verify pause and stop separately, with the original application left open. Show uncertainty while handback is unresolved.
- Check rendered controls and bilingual settings on a scoped display. Use an owned test broker or a verified idle, owner-coordinated run for restart acceptance.
