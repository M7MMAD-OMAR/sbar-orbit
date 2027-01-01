# Windows compatibility plan

Written 29 October 2026 as a deferred design. Windows currently has metadata and service contracts. Source, runner, installed and actual-host evidence have different scopes. See the [support table](support-tiers.md) and [Windows evidence](windows-measured.md).

## 1. Source baseline and remaining gaps

The source now includes platform worker routing and acknowledgement, and a [managed Windows companion](../desktop/windows/MainForm.cs). Native handoff, opening, capture and input remain gated. Capability reporting must reflect the qualified backend.

Windows has the shared TypeScript layers and infrastructure, and no native control adapter.

| Piece | State | Where |
| --- | --- | --- |
| Launcher, installer | `bin/sbar-orbit.cmd`, `install.cmd`, delegating to `scripts/install.ts` | `bin/`, `install.cmd` |
| Broker and MCP adapter | Platform independent Bun code | `src/ipc.ts`, `src/mcp.ts`, `src/session-mcp.ts` |
| Broker endpoint protection | DACL rewrite and check through icacls | `src/socket-acl.ts` |
| Autostart | Per user logon scheduled task, not a service (session 0 cannot host the UI) | `src/windows-autostart.ts` |
| Resource budget | Named job object | `src/windows-job.ts`, `scripts/limited.ts` |
| Update flow | Pointer file instead of symlink, win32 branches | `src/update.ts`, `src/managed-lifecycle.ts` |
| Application discovery | App Paths metadata | `src/application-discovery.ts` |
| Native availability | Refuses any platform but Linux | `src/native-availability.ts` |

### Per feature of the current round

| Feature | Windows today | Reason and file |
| --- | --- | --- |
| `orbit_act` batching (`actions`) | Partly | The orchestration is TypeScript (`src/session.ts` `batch`) and platform independent; it dispatches to a native backend that does not exist on Windows. No action can run. |
| Settled `capture` | Not at all | Implemented in `src/native/session.py` over the Hyprland plugin. No Windows capture code. |
| Text observation (`observe` format text or both) | Not at all | AT-SPI in `src/native/a11y*.py`. No UI Automation code exists. |
| Curved cursor, hover, press, hold, drag | Not at all | The Hyprland plugin `experiments/ghost-cursor/plugin/ghostinput.cpp`. |
| Panel controls, About, Settings | Not at all | GTK4 Python in `desktop/panel*.py`; `bin/sbar-orbit.cmd` refuses `panel` and `settings`; `src/desktop-settings.ts` and `src/native-settings.ts` throw on non Linux. |
| Forwarded window placement | Not at all | `src/native/window_placement.py`, Hyprland specific. |
| Clipboard paste for untypeable text | Not at all | `src/native/paste.py`, Wayland data control. |
| Update flow | Contract tested, not run live | `tests/update.test.ts` passes on a Windows runner (see section 5). A real managed update on a real Windows desktop is `unmeasured`. |
| Install, launcher, autostart, broker | Source contracts and a broker smoke run on a runner | Section 5. Not a person's desktop. |

A defect found while inventorying: `doctor` reports the full capability list (`windows`, `click`,
`observe` and others) without regard to platform (`src/session.ts`, near the `doctor` method). On
Windows that advertises capabilities that do not exist. Fix belongs in `src/session.ts`, which another
session is editing; it is listed in section 6.

## 2. What Windows allows

The links in this section identify the sources used in the October design. Items without support in those sources are marked `unsourced` or `unmeasured`.

### Focus, integrity and enumeration
- `IsWindowVisible` still returns true for windows on other virtual desktops; they are cloaked, so
  enumeration must also read `DWMWA_CLOAKED` ([Old New Thing, 2020-03-02](https://devblogs.microsoft.com/oldnewthing/20200302-00/?p=103507), [DWMWINDOWATTRIBUTE](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute)).
- `SendInput` is subject to UIPI: input goes only to windows at an equal or lower integrity level, and a
  blocked call reports no UIPI cause ([SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)).
  An elevated application window cannot be driven by Orbit at normal integrity. UIAccess needs a signed
  binary in a secure location and an administrator launch ([UI Automation security](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-securityoverview)).
- `SetForegroundWindow` has restrictions and may only flash the taskbar
  ([documentation](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow)).
  The design rule is therefore the same as the project rule: agent actions never call it.

### Input
- `SendInput` inserts into the global input stream. `KEYEVENTF_UNICODE` and scancode events reach the
  foreground thread ([KEYBDINPUT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-keybdinput)),
  so keyboard input through it needs focus. Absolute mouse coordinates are normalised to 0..65535 and map
  to the primary monitor unless `MOUSEEVENTF_VIRTUALDESK` is set ([MOUSEINPUT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-mouseinput)).
  The cursor is documented as a shared resource ([SetCursorPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setcursorpos)).
- No documented API was found that delivers a real pointer click to another process's window without
  moving the system cursor and without activating it. That is a negative finding based on absence, so it
  is `unproven` until tested, but the plan assumes it.
- Window messages (`PostMessage`) and UI Automation patterns do not pass through the input stream, so
  they are the candidates for background action. Whether `InvokePattern`, `SetValue` or touch and pen
  injection move the cursor or change focus is `unsourced`; each needs a measurement on a real desktop.
  `SetFocus` on an automation element sets keyboard focus ([IUIAutomationElement::SetFocus](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-setfocus)).

### Capture
- Windows.Graphics.Capture can be created for a window through `IGraphicsCaptureItemInterop::CreateForWindow`,
  minimum Windows 10 1903 ([documentation](https://learn.microsoft.com/en-us/windows/win32/api/windows.graphics.capture.interop/nf-windows-graphics-capture-interop-igraphicscaptureiteminterop-createforwindow)).
  The system draws a yellow border around the captured item ([screen capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture)).
  Removing it needs user consent and a package capability, Windows 10 2104 or later
  ([IsBorderRequired](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired)).
  Cursor capture can be switched off from 2004 ([IsCursorCaptureEnabled](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.iscursorcaptureenabled)).
  That an occluded or minimised window is captured is only a third party claim; `unmeasured`.
- `PrintWindow` documents only `PW_CLIENTONLY`; `PW_RENDERFULLCONTENT` appears in WebRTC source and
  community answers, not on Learn ([PrintWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow)).
- Origin mismatch, the same class we met on Firefox: `GetWindowRect` includes invisible resize borders and
  is DPI virtualised for unaware callers, while `DWMWA_EXTENDED_FRAME_BOUNDS` is the visible rectangle and is
  not DPI adjusted ([GetWindowRect](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowrect)).
  UI Automation coordinates are physical and a non DPI aware client gets wrong values at non 96 DPI
  ([screen scaling](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-screenscaling)).
  Rule for the adapter: one DPI aware process, crop by extended frame bounds, derive click space from the same
  rectangle, and measure the origin with a fixture the way `docs/web-flows-campaign.md` did.
- `SetWindowDisplayAffinity` with `WDA_EXCLUDEFROMCAPTURE` (Windows 10 2004) keeps the caller's own window out
  of capture ([documentation](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity)).
  It applies to the caller's own windows only, which is what the cursor overlay needs.

### Accessibility
- UI Automation is the tree and the text source. Chromium turns accessibility on when it detects automation
  clients and accepts `--force-renderer-accessibility` ([Chromium notes](https://textslashplain.com/2021/10/12/accessibility-uia-troubleshooting/),
  [Chrome UIA update](https://developer.chrome.com/blog/windows-uia-support-update)); both are search result
  sources, not fetched Learn pages. Whether an already running Electron application honours it after the fact is
  `unsourced`. Firefox's default UIA path was planned; whether it shipped as default is `unsourced`.
- Calling the COM interface from Bun through `bun:ffi` is a risk (`unsourced` but obvious); the plan uses a helper
  executable instead.

### Workspaces
- The documented `IVirtualDesktopManager` can read a window's desktop and test the current one, but
  `MoveWindowToDesktop` does not work for windows the calling process does not own, and there is no API to
  enumerate desktops ([Windows SDK blog](https://learn.microsoft.com/en-us/archive/blogs/winsdk/virtual-desktop-switching-in-windows-10), [Old New Thing, 2020-11-23](https://devblogs.microsoft.com/oldnewthing/20201123-00/?p=104476)).
  Arbitrary placement is described as the person's job. The undocumented internal interfaces change between builds
  (third party libraries such as pyvda and VirtualDesktopAccessor track them; `unmeasured` here). So a numbered
  visible workspace cannot be built on documented Windows APIs.

### Cursor overlay
- A second system cursor does not exist as a documented feature. The agent cursor is therefore a drawn overlay:
  a layered, click through, topmost, non activating window with per pixel alpha. The flags and their behaviour
  over fullscreen exclusive and elevated windows are `unsourced` in this research and must be measured.
  Excluding it from capture uses the affinity above.

### Runtime
- AF_UNIX exists on Windows (stream only, no ancillary data) ([announcement](https://devblogs.microsoft.com/commandline/af_unix-comes-to-windows/)).
  The repository already binds it with `Bun.serve({ unix })` and rewrites the DACL (`src/ipc.ts`, `src/socket-acl.ts`).
- Services run in session 0 and cannot show or drive the user's desktop ([Session 0](https://learn.microsoft.com/en-us/archive/blogs/winsdk/launching-an-interactive-process-from-windows-service-in-windows-vista-and-later)),
  which is why autostart is a logon task.

## 3. Capability table

| Capability | Evidence or qualification |
| --- | --- |
| Launcher, broker, MCP, doctor and preflight | Dated source or runner evidence. Qualify installation and startup separately. |
| Logon task and managed update | Source and runner contracts only. Real logon and managed update remain unmeasured. |
| Discovery and window metadata | Source implementation. Exact original window binding needs real-host qualification. |
| Capture and text observation | Candidate routes. Qualify exact target, freshness, crop, consent and provider behavior per route. |
| Semantic invoke, value and toggle | Candidate UI Automation routes. Verify actual effect and owner focus and pointer state for each supported app and control. |
| Coordinate, focused keyboard and clipboard input | Unavailable under the current contract until independently qualified to preserve exact visible target and owner state. |
| Numbered visible workspaces | Unavailable until the adapter proves native workspace identity. Logical session order is a companion display field. |
| Managed Windows companion | Existing source; qualify build and packaging separately from original-app control. |

## 4. Architecture

Reuse the existing platform selection, worker entry and acknowledgement seam in [the native worker](../src/native-worker.ts), and the managed companion. Advertise only qualified backend capabilities. The broker owns batch policy and deadlines. Each adapter must prove frame identity, crop, freshness and settlement for its own capture route. Qualify any capture fallback independently with the same scope and owner-state checks.

Select a qualified delivery route before dispatch. Record its delivery mechanism separately from its verified application effect. Refuse if no route qualifies. An alternative requiring focus changes or different workspace semantics needs its own owner decision. A session ordering label can organize the companion UI while native workspace operations remain gated.

Before extending the helper, record the owning component, exact build and wire contract, signing boundary and rollback behavior. Measure capture origin tolerance and actual intended-control effects across the supported DPI and monitor cases.

## 5. Runner evidence (source and service contracts only)

These runs launch no desktop application. The workflow is `.github/workflows/platform-probes.yml`, manual only.

| Run | Content | Result |
| --- | --- | --- |
| [40873113067](https://github.com/M7MMAD-OMAR/sbar-orbit/actions/runs/40873113067) | Every test file on its own, before the Windows fixes | Windows: 15 red files, 31 failed tests; macOS 14 red files, 24 failed |
| [40874360118](https://github.com/M7MMAD-OMAR/sbar-orbit/actions/runs/40874360118) | agent-contract, packaging, windows-autostart after the tar fix | Windows autostart still red: `whoami.exe` resolved to a GNU build |
| [40874684125](https://github.com/M7MMAD-OMAR/sbar-orbit/actions/runs/40874684125) | Every test file, after the System32 fixes | Windows: 11 red files, 16 failed of 441 passed; macOS 13 red files, 21 failed of 450 passed; Ubuntu 32 red files, 91 failed |
| [40875609730](https://github.com/M7MMAD-OMAR/sbar-orbit/actions/runs/40875609730) | Broker smoke, launcher help, system tool test, on all three runners | Green. On `windows-latest` a private broker bound a socket under `%TEMP%`, answered `doctor` with `platform` win32, and `bin/sbar-orbit.cmd help` printed "Windows adapter not implemented". The same `doctor` reply still lists `backend` native and the full capability list on win32, which confirms the defect in section 1. |

Fixed from these runs: GNU tar from Git for Windows read `C:\` as a host (`tarExecutable` in `src/platform.ts`);
GNU `whoami` rejected `/user`, which broke the logon task SID (`systemArgv`, applied in
`src/lifecycle-command.ts` and `src/installed-startup-diagnostic.ts`).

Windows files still red after the fixes (11 files, 16 tests). None was shown to be a Windows only product defect:
- Linux only subjects that are not skipped: `native-existing` and `native-only` fail with the Linux only
  refusals (`requireNativeAdapter`, `desktop-settings.ts`), and `native-window-geometry` spawns
  `/usr/bin/python3` (red on Windows only, green on Ubuntu). They need `linuxOnlySuite` markers or fixtures.
- Stale references to removed files, shown by the ENOENT in the reports: `theme` (`viewer/style.css`),
  `windows-crash-evidence` (`src/chrome.ts`), `cli-pipe-timeout-controlled` (`tests/cli-output.test.ts`).
- Red on Windows, macOS and Ubuntu alike, cause not triaged: `ci-desktop` (the installed smoke reports another
  routing than desktop-only), `readme-claims`, `semantic-taint`, `session-mcp`, `windows-owned-census`.

## 6. Order of work

1. Bring doctor reporting into line with the platform acknowledgement and availability in [the broker](../src/session.ts) and [native availability](../src/native-availability.ts).
2. Use the existing worker and companion boundaries. Define the exact owner, files, helper build, request and response contract, previous supported state and rollback before extending native routes.
3. Keep installer, companion, original window identity, capture and semantic effects as separately measured capabilities. Check platform routing and packaging with [routing fixtures](../tests/platform-native-routing.test.ts) and [package fixtures](../tests/windows-desktop-package.test.ts).
4. Qualify each supported original-app operation on a real Windows desktop. Record exact app and OS build, visible workspace identity, mixed DPI and monitor checks where applicable, actual effect and owner preservation in [Windows evidence](windows-measured.md).

## 7. Risks

- Foreground pointer delivery can change owner state. Keep the route unavailable unless it meets the current contract or the owner separately approves a revised one.
- Elevated windows cannot be driven without UIAccess and a signed build. Orbit should refuse them by name.
- Capture border and consent: the yellow border is the default; borderless needs consent and packaging.
- Origin mismatch between capture and click space: measure on Firefox, Chromium, a Win32 and a packaged app
  before claiming input and capture together.
- Accessibility depends on each application's provider; Electron and Chromium need activation.
- Antivirus and SmartScreen reactions to an unsigned helper that injects input; a signing decision is needed; see [Windows signing](windows-signing.md) for the decision record.
- Virtual desktops: do not ship an undocumented interface.
- Runner results are not a person's desktop.

## 8. Release evidence and limits

The dated Windows runner smoke established private broker startup, a doctor response and launcher help in its named environment. The later positive-install attempt failed at `health / broker-not-ready`; see the [November verification record](linux-verification-2026-11-04.md). Source and runner contracts cover only the named tooling and service operations. Real logon, installation, managed updates and original-application control require matching evidence. Use the [support table](support-tiers.md) for current release wording.
