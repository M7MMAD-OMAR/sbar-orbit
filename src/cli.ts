import { startBroker, call } from "./ipc";
import { serviceSocketPath } from "./service";
import { OrbitError } from "./errors";
import { ConversationUsage } from "./conversation-usage";
import { observationOptions, saveObservation } from "./observation-output";
import { writeCliOutput } from "./cli-output";
import { configureCaller } from "./caller";
import { commandLanguage } from "./command-language";
import { arabicCliError, arabicReadiness } from "./cli-messages";

/**
 * The action document for `act`, from an argument, a file, or standard input.
 *
 * `act ID '{"type":"navigate",...}'` is the documented form and still works. It is also the form
 * that cannot be typed reliably on Windows: PowerShell strips the inner quotes before the process
 * sees them, so the CI job that drives this had to route the whole command back through `cmd /c`
 * with doubled quotes, and the first runner it ran on still produced
 * `CLI_ERROR: JSON Parse error: Unterminated string`. Quoting is the host shell's business and not
 * something a caller should have to defeat, so two shell independent forms are accepted:
 *
 *   act ID @path/to/action.json     read the document from a file
 *   act ID -                        read the document from standard input
 *
 * A malformed document now says what it could not parse and where it came from, rather than
 * surfacing Bun's parser message with no context.
 */
/** Stdin byte bound only. Native stream buffers and time waiting for input are not qualified here. */
async function readActionStdin(): Promise<string> {
  const maximum = 1_048_576;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let used = 0, ended = false;
  const oversized = new OrbitError("INVALID_REQUEST", "The action document from standard input exceeds 1 MiB.");
  try {
    const bytes = new Uint8Array(maximum); // Allocate before acquiring an owned reader.
    reader = Bun.stdin.stream().getReader(); // No runtime chunk-size guarantee.
    for (;;) {
      const part = await reader.read(); // Only one owned read is pending at a time.
      if (part.done) {
        // Preserve Response.text UTF-8 replacement/BOM behavior, after counting raw bytes.
        const text = new TextDecoder("utf-8").decode(bytes.subarray(0, used));
        ended = true; return text;
      }
      if (!(part.value instanceof Uint8Array)) throw new Error("Unexpected input chunk");
      if (part.value.byteLength === 0) continue;
      if (part.value.byteLength > maximum - used) throw oversized;
      bytes.set(part.value, used); used += part.value.byteLength;
    }
  } catch (error) {
    if (error === oversized) throw oversized;
    throw new OrbitError("INVALID_REQUEST", "Could not read action document from standard input");
  }
  finally {
    if (reader) {
      if (!ended) {
        // Cancellation is requested, not awaited or treated as producer-stop proof.
        // There is no pending read after an oversized fulfilled chunk is rejected.
        try { void reader.cancel().catch(() => {}); } catch { /* Fixed input refusal remains. */ }
      }
      try { reader.releaseLock(); } catch { /* No second read or raw exception disclosure. */ }
    }
  }
}

/** POSIX-only bounded reads from one opened handle. Advisory path stat avoids ordinary
 * special files, but a hostile swap can still cause device OPEN side effects. O_NONBLOCK
 * is not a filesystem deadline, namespace lock, or universal hostile-path guarantee. */
async function readActionFile(path: string): Promise<string> {
  const maximum = 1_048_576;
  const { statSync, constants } = await import("node:fs");
  const { open } = await import("node:fs/promises");
  const missing = () => new OrbitError("INVALID_REQUEST", `No action document at ${path}`);
  const unreadable = () => new OrbitError("INVALID_REQUEST", `Could not read action document at ${path}`);
  const knownSize = (size: number) => new OrbitError("INVALID_REQUEST", `The action document at ${path} is ${size} bytes. An action document is a small JSON object, and anything past 1 MiB is a mistyped path.`);
  const notRegular = new OrbitError("INVALID_REQUEST", `The action document at ${path} is not a regular file. A device, a FIFO or a directory cannot be read as one.`);
  const oversized = new OrbitError("INVALID_REQUEST", `The action document at ${path} exceeds 1 MiB.`);
  const nonblocking = constants.O_NONBLOCK;
  if (typeof nonblocking !== "number" || !Number.isSafeInteger(nonblocking) || nonblocking <= 0 || nonblocking > 0x7fffffff
      || typeof constants.O_RDONLY !== "number" || !Number.isSafeInteger(constants.O_RDONLY) || constants.O_RDONLY < 0)
    throw new OrbitError("INVALID_REQUEST", "Nonblocking action-file input is unavailable; use standard input with a bare -");
  let observed: import("node:fs").Stats;
  try { observed = statSync(path); } catch (error) {
    const code: unknown = error && typeof error === "object" ? Object.getOwnPropertyDescriptor(error, "code")?.value : undefined;
    throw code === "ENOENT" ? missing() : unreadable();
  }
  if (!observed.isFile()) throw notRegular;
  // Conservatively refuse an observed oversized file even if it later shrinks.
  if (observed.size > maximum) throw knownSize(observed.size);
  let handle: Awaited<ReturnType<typeof open>> | undefined, openedTooBig: OrbitError | undefined, primary: OrbitError | undefined;
  try {
    // Follow regular-file symlinks as before. This descriptor, not the path, supplies all data.
    handle = await open(path, constants.O_RDONLY | nonblocking);
    const opened = await handle.stat();
    if (!opened.isFile()) throw notRegular;
    if (opened.size > maximum) { openedTooBig = knownSize(opened.size); throw openedTooBig; }
    const bytes = new Uint8Array(maximum + 1); let used = 0;
    for (;;) {
      const requested = Math.min(65_536, maximum + 1 - used);
      const result = await handle.read(bytes, used, requested, used);
      if (!Number.isSafeInteger(result.bytesRead) || result.bytesRead < 0 || result.bytesRead > requested) throw missing();
      if (result.bytesRead === 0) return new TextDecoder().decode(bytes.subarray(0, used));
      used += result.bytesRead;
      if (used > maximum) throw oversized;
    }
  } catch (error) {
    primary = error === notRegular ? notRegular : error === oversized ? oversized
      : openedTooBig !== undefined && error === openedTooBig ? openedTooBig : unreadable();
    throw primary;
  } finally {
    if (handle) {
      const owned = handle; handle = undefined;
      // One API close attempt. Keep an earlier sanitized refusal, never a raw close
      // cause; close failure on an otherwise valid document prevents RPC too.
      try { await owned.close(); } catch { if (!primary) throw unreadable(); }
    }
  }
}

async function actionDocument(argument: string | undefined): Promise<unknown> {
  let source = "the command line";
  let raw = argument ?? "null";
  if (argument === "-") { source = "standard input"; raw = await readActionStdin(); }
  else if (argument?.startsWith("@")) {
    const path = argument.slice(1);
    source = path;
    if (process.platform !== "win32") raw = await readActionFile(path);
    else {
    // Windows legacy file behavior is unchanged and is not newly qualified here.
    // A REGULAR FILE, checked before anything is read. `Bun.file(path).text()` on a character device
    // reads without bound: measured on Fedora 44, `act s @/dev/zero` reached 8.4 GiB resident in 8
    // seconds with nothing on stdout and no error, and a FIFO nobody writes to hangs on the same
    // line with no memory growth at all, which is the quiet form of it. The documented remedy for a
    // shell that eats quotes IS `@path`, so a mistyped path that lands on a device turns a one line
    // command into an out of memory event, and on a machine where several agents share one budget
    // that is everyone's problem rather than this process's.
    const file = Bun.file(path);
    const { statSync } = await import("node:fs");
    let regular: boolean;
    try { regular = statSync(path).isFile(); }
    catch { throw new OrbitError("INVALID_REQUEST", `No action document at ${path}`); }
    if (!regular) throw new OrbitError("INVALID_REQUEST",
      `The action document at ${path} is not a regular file. A device, a FIFO or a directory cannot be read as one.`);
    // And a ceiling even on a regular file, since a regular file can also be enormous. An action
    // document is a small object; a megabyte is already far past anything legitimate.
    if (file.size > 1_048_576) throw new OrbitError("INVALID_REQUEST",
      `The action document at ${path} is ${file.size} bytes. An action document is a small JSON object, and anything past 1 MiB is a mistyped path.`);
    try { raw = await file.text(); }
    catch { throw new OrbitError("INVALID_REQUEST", `No action document at ${path}`); }
    }
  }
  try { return JSON.parse(raw); }
  catch (error) {
    // The parser's message is NOT repeated, and that is the whole point of this branch. Bun quotes
    // the offending token in it, so a file that can be read but not parsed had its first token
    // echoed to stdout: `act s @secrets.env` answered with the name and value sitting at the top of
    // that file. Not a privilege boundary, since the CLI runs as the person and could read the file
    // anyway, but a disclosure into a channel that LEAVES the process: an agent host captures this
    // stdout, and a person pasting a failed command into an issue pastes the first token of whatever
    // they pointed at. src/policy.ts and src/diagnostics.ts both work to keep file content out of
    // every record; this path put it into one.
    //
    // The parse failure is reported WITHOUT the parser's message and without any content from the
    // document. Bun's message carries no position, only the quoted token, so there is no position to
    // report either.
    //
    // Recovering one by bisection was tried and removed: it assumed Bun distinguishes an INCOMPLETE
    // document from a WRONG one, and it does not. `{`, `{"a"` and `{"type": "observe",` all fail
    // with ordinary syntax messages rather than an end-of-input one, so every prefix reads as wrong,
    // the search collapses to zero, and the answer is a confident "at position 0" on every document
    // alike. A number that is always the same number is worse than no number: it reads as a
    // measurement and is not one.
    //
    // The document's LENGTH is reported, which is the one fact available here that is both true and
    // useful: it separates "the shell truncated my JSON" from "my JSON is wrong" without quoting a
    // single byte of it.
    throw new OrbitError("INVALID_REQUEST",
      `The action document from ${source} is not JSON (${raw.length} characters read). Where a shell eats quotes, pass it as a file with @path or on standard input with a bare -.`);
  }
}

// The fourth word means whatever the verb needs: an account name to create with, a restore point to
// return to. Named for its position rather than for one of its meanings.
//
// Two flags are taken out first so they never shift a positional word. --owner presents the owner
// credential file next to the broker socket: it is for the person at their own terminal, and an agent
// shelling out does not pass it, so the broker keeps seeing that agent as itself. --mine limits
// `session stop` to the sessions this caller owns.
const invocationArguments = process.argv.slice(2);
const owner = process.argv.includes("--owner") || process.env.ORBIT_OWNER === "1";
const mine = process.argv.includes("--mine");
for (const flag of ["--owner", "--mine"]) while (process.argv.includes(flag)) process.argv.splice(process.argv.indexOf(flag), 1);
configureCaller({ kind: "cli", owner });
const [command, verb, arg, fourth] = process.argv.slice(2);
try {
  const usage = new ConversationUsage(command === "usage" ? arg : undefined);
  if (command !== "usage" && command !== "serve" && command !== "native-settings" && command !== "native-prepare" && command !== "native-plugin" && command !== "native-refresh" && command !== "native-check" && command !== "native-leases") await usage.assertEnabled();
  if (command === "vision") {
    if (owner || mine || !usage.conversationId || invocationArguments.length !== 3 || arg !== "-"
        || (verb !== "list" && verb !== "check" && verb !== "compare"))
      throw new OrbitError("INVALID_REQUEST", "Set ORBIT_CONVERSATION_ID and use vision list|check|compare - with JSON on stdin");
    const { inspectVision } = await import("./vision-check");
    const result = await inspectVision(verb, await actionDocument(arg), usage);
    await usage.assertEnabled();
    await writeCliOutput({ ok: true, result });
  } else if (command === "guide") {
    if (owner || mine || invocationArguments.length !== 3 || (verb !== "--share-window" && verb !== "--share-stream") || arg !== "-")
      throw new OrbitError("INVALID_REQUEST", "Use guide --share-window|--share-stream - without owner privileges");
    if (!usage.conversationId) throw new OrbitError("CONVERSATION_REQUIRED", "Set ORBIT_CONVERSATION_ID for guidance");
    const { guideWindow, guideStream } = await import("./guide");
    if (verb === "--share-stream") await guideStream(usage);
    else {
      const result = await guideWindow(await actionDocument(arg), usage);
      await usage.assertEnabled();
      await writeCliOutput({ ok: true, result });
    }
  } else if (command === "usage") {
    if (!usage.conversationId) throw new OrbitError("CONVERSATION_REQUIRED", "Set ORBIT_CONVERSATION_ID for this conversation, or use usage on|off|status ID");
    if (!["on", "off", "status"].includes(verb ?? "") || fourth !== undefined) throw new OrbitError("INVALID_REQUEST", "Use usage on|off|status [ID]");
    console.log(JSON.stringify({ ok: true, result: verb === "status" ? await usage.status() : await usage.set(verb as "on" | "off") }));
  } else if (command === "diagnostics") {
    const { Diagnostics, diagnosticRoot } = await import("./diagnostics");
    const socket = process.env.ORBIT_SOCKET ?? serviceSocketPath();
    let report: unknown;
    try { report = await call(socket, "diagnostics.report"); }
    catch {
      // Observed off also prevents reading the local fallback, not merely stdout.
      await usage.assertEnabled();
      try { report = await new Diagnostics(diagnosticRoot()).report(); }
      catch (error) { await usage.assertEnabled(); throw error; }
    }
    await usage.assertEnabled();
    console.log(JSON.stringify(report, null, 2));
  } else if (command === "status") {
    // Read-only, and reachable without ORBIT_SOCKET when the managed broker is running.
    const { readStatus, summarize, socketFromEnvironment } = await import("./status");
    const status = await readStatus(socketFromEnvironment(), async () => usage.assertEnabled()).catch(async error => {
      // A failed admitted read can also carry private broker metadata. Observed
      // usage off takes precedence; when still on, preserve the original failure.
      await usage.assertEnabled();
      throw error;
    });
    // Recheck after pending-version disk reads too. This suppresses observed off,
    // not already admitted reads or an atomic filesystem-to-stdout off/on race.
    await usage.assertEnabled();
    console.log(JSON.stringify({ ...status, summary: summarize(status) }, null, process.argv.includes("--json") ? 0 : 2));
  } else if (command === "native-prepare") {
    if (arg !== undefined && (arg !== "--plugin-manifest" || !fourth || process.argv.slice(2).length !== 4))
      throw new OrbitError("INVALID_REQUEST", "Use native-prepare ABSOLUTE_EMPTY_PRIVATE_DIRECTORY [--plugin-manifest ABSOLUTE_PRIVATE_JSON]");
    const { prepareNative } = await import("./native-prepare");
    console.log(JSON.stringify(await prepareNative(verb, fourth)));
  } else if (command === "native-refresh") {
    const rest = process.argv.slice(3);
    const manifest = rest[0] === "--plugin-manifest" ? rest[1] : undefined;
    const ifConfigured = rest.includes("--if-configured");
    if (rest.length !== (manifest === undefined ? 0 : 2) + (ifConfigured ? 1 : 0) || (manifest === undefined && rest.length > 0 && !ifConfigured))
      throw new OrbitError("INVALID_REQUEST", "Use native-refresh [--plugin-manifest ABSOLUTE_PRIVATE_JSON] [--if-configured]");
    const { refreshNative } = await import("./native-prepare");
    console.log(JSON.stringify(await refreshNative(manifest, ifConfigured)));
  } else if (command === "native-check") {
    // The regression check: compositor, prepared plan, plugin build, loaded plugin and the service
    // environment must agree. Plain sentences, and a non-zero exit when they do not.
    if (process.argv.slice(2).length !== 1) throw new OrbitError("INVALID_REQUEST", "Use native-check");
    if (process.platform !== "linux") throw new OrbitError("UNSUPPORTED", "Native check requires Linux and Hyprland");
    const { nativeStateRoot } = await import("./native-prepare");
    const { diagnoseNative } = await import("./native-readiness");
    const report = await diagnoseNative(nativeStateRoot());
    const arabic = commandLanguage() === "ar";
    const lines: string[] = [];
    if (report.ready) lines.push(arabic ? "يتطابق مدير العرض مع إعداد التحكم والإضافة المبنية والمحملة."
      : "OK: compositor, plan, plugin build and loaded plugin agree.");
    for (const problem of report.problems) {
      if (arabic) {
        lines.push(problem.code, problem.blocking ? "يتعذر بدء التحكم." : "ملاحظة.");
        if (Object.hasOwn(arabicReadiness, problem.code)) lines.push(arabicReadiness[problem.code]!);
        lines.push("  تفاصيل التشخيص والإجراء المقترح", `  ${problem.message}`, `  ${problem.fix}`);
      } else {
        lines.push(`${problem.blocking ? "BLOCKING" : "NOTE"} ${problem.code}: ${problem.message}`, `  Fix: ${problem.fix}`);
      }
    }
    if (report.lastRefresh && !report.lastRefresh.ok) {
      const { at, message } = report.lastRefresh;
      if (arabic) lines.push("تعذر تحديث إعداد التحكم في المحاولة الأخيرة.", `  ${at}: ${message}`);
      else lines.push(`NOTE last native-refresh failed at ${at}: ${message}`);
    }
    console.log(lines.join("\n"));
    process.exitCode = report.ready ? 0 : 1;
  } else if (command === "native-plugin") {
    if (process.argv.slice(2).length !== 3)
      throw new OrbitError("INVALID_REQUEST", "Use native-plugin status|load|unload|resume ABSOLUTE_PREPARATION_DIRECTORY");
    const { nativePlugin } = await import("./native-prepare");
    console.log(JSON.stringify(await nativePlugin(verb, arg)));
  } else if (command === "native-leases") {
    // Lists native application leases, or releases one whose Orbit worker is gone. A lease that a
    // broker session still holds, even one that is closing, is never released from here.
    const { nativeLeases } = await import("./native-prepare");
    const { socketFromEnvironment } = await import("./status");
    let live: string[] = [];
    try {
      // The lease ids alone, which every caller may read: a redacted session list would hide the
      // leases of other agents' sessions and let this command release one that is still held.
      try {
        const reply = await call(socketFromEnvironment(), "session.live-leases") as { leases?: string[] };
        live = reply.leases ?? [];
      } catch (error) {
        // A broker started before this method existed answers with the full list, which it never redacts.
        if (!(error instanceof OrbitError && error.code === "UNSUPPORTED")) throw error;
        const { readStatus } = await import("./status");
        const status = await readStatus(socketFromEnvironment()) as { sessions?: { state?: string; handoff?: { appId?: string } }[] };
        live = (status.sessions ?? []).filter(session => session.state !== "closed").flatMap(session => session.handoff?.appId ? [session.handoff.appId] : []);
      }
    } catch { /* no broker running means no live session holds a lease */ }
    console.log(JSON.stringify(await nativeLeases(verb, arg, live)));
  } else if (command === "native-settings") {
    if (verb !== undefined) throw new OrbitError("INVALID_REQUEST", "Use native-settings without action or configuration arguments");
    const { openNativeSettings } = await import("./native-settings");
    await openNativeSettings();
    console.log(JSON.stringify({ ok: true, result: { closed: true } }));
  } else if (command === "update") {
    // Check and stage reach the registry; activation requires an idle managed broker.
    const { activateVersion, updateStatus, pruneVersions, checkForUpdate, prepareVersion, runUpdate, setAutomaticUpdates, automaticUpdates } = await import("./update");
    const running = (await import("../package.json")).version;
    if (verb === undefined || verb === "status") console.log(JSON.stringify({ ...await updateStatus(), automatic: await automaticUpdates() }, null, 2));
    else if (verb === "on" || verb === "off") {
      const outcome = await setAutomaticUpdates(verb === "on");
      console.log(JSON.stringify(outcome, null, 2));
      if (verb === "on" && !outcome.automatic) process.exitCode = 1;
    }
    else if (verb === "run") console.log(JSON.stringify(await runUpdate(running), null, 2));
    else if (verb === "check") console.log(JSON.stringify(await checkForUpdate(running), null, 2));
    else if (verb === "stage") {
      // Reaches the feed and the network, and stops there. Preparing is the half that is safe to do
      // while a session is open, because nothing points at what it prepares.
      const found = await checkForUpdate(running);
      if (!found.eligible) { console.log(JSON.stringify(found, null, 2)); process.exitCode = 1; }
      else {
        const prepared = await prepareVersion(found.eligible);
        console.log(JSON.stringify({ ...found, ...prepared }, null, 2));
        if (!prepared.prepared) process.exitCode = 1;
      }
    }
    else if (verb === "activate") {
      if (!arg) throw new OrbitError("INVALID_REQUEST", "Use update activate VERSION");
      const outcome = await activateVersion(arg);
      console.log(JSON.stringify(outcome, null, 2));
      if (!outcome.activated) process.exitCode = 1;
    }
    else if (verb === "prune") console.log(JSON.stringify(await pruneVersions(), null, 2));
    else throw new OrbitError("INVALID_REQUEST", "Use update status|on|off|check|stage|run|activate VERSION|prune");
  } else if (command === "autostart" && process.platform === "win32") {
    // The Windows half of what `scripts/service.ts autostart` is on Linux. It lives here rather than
    // there because that script is systemd all the way down, and because `src/cli.ts` is the file
    // `bin\sbar-orbit.cmd` falls through to. Read only by default: `status` answers what is
    // registered, and enabling or disabling is an explicit verb.
    const { enableLogonTask, disableLogonTask, logonTaskStatus, registeredTaskXml, rejectedMechanisms } = await import("./windows-autostart");
    if (verb === undefined || verb === "status")
      console.log(JSON.stringify({ ...await logonTaskStatus(), registeredXml: await registeredTaskXml(), rejected: rejectedMechanisms }, null, 2));
    else if (verb === "enable") {
      // The launcher this command was invoked by, so the task names a stable entry rather than the
      // checkout behind it. Same rule as the connector configuration, and the .cmd launcher already
      // sets ORBIT_LAUNCHER for the adapter.
      if (!arg && !process.env.ORBIT_LAUNCHER) throw new OrbitError("INVALID_REQUEST", "Use autostart enable PATH\\TO\\sbar-orbit.cmd");
      console.log(JSON.stringify(await enableLogonTask(arg ?? process.env.ORBIT_LAUNCHER!), null, 2));
    }
    else if (verb === "disable") console.log(JSON.stringify(await disableLogonTask({ launcher: arg ?? process.env.ORBIT_LAUNCHER }), null, 2));
    else throw new OrbitError("INVALID_REQUEST", "Use autostart enable PATH|disable|status");
  } else if (command === "clean") {
    // Profiles that outlived their broker. No socket is needed; a live broker's directory is kept.
    // Two roots, swept together and reported separately. The egress sockets live under
    // XDG_RUNTIME_DIR rather than under the workspace root, so `cleanWorkspaces` never saw them and
    // no `clean` path removed them: a broker killed with SIGKILL left its directory on tmpfs for
    // good, and tmpfs pages are charged to the cgroup that wrote them.
    const { cleanWorkspaces, cleanEgress } = await import("./workspace-storage");
    console.log(JSON.stringify({ workspaces: await cleanWorkspaces(), egress: await cleanEgress() }, null, 2));
  } else if (command === "doctor" && process.argv.includes("--report")) {
    // Deliberately local, and before the branch that requires a socket. The most common thing a person
    // reports is a broker that will not start, which is exactly the case a broker RPC cannot answer.
    // Nothing here needs Orbit to be running, and nothing here leaves the machine on its own.
    let report: Record<string, unknown>;
    try {
      const { describeDesktopMachine, desktopHostClassTier } = await import("./desktop-machine");
      const { version } = await import("../package.json");
      report = {
        ...await describeDesktopMachine(),
        orbitVersion: version,
        // What this host class may claim, which is never what it managed to run.
        tier: { ...await desktopHostClassTier(), reference: "docs/desktop-only.md" },
        paste: "This report is safe to paste into a public issue. Read it first anyway.",
      };
    } catch (error) {
      await usage.assertEnabled();
      throw error;
    }
    // Read-result sampling only: accepted host reads are not cancelled, and off
    // after this check cannot retract bytes already handed to stdout.
    await usage.assertEnabled();
    console.log(JSON.stringify(report, null, 2));
  } else if (command === "serve") {
    // A managed broker binds the fixed path a service unit and generated host configuration expect.
    const managed = process.argv.includes("--managed-socket");
    const broker = await startBroker(managed ? { socketPath: serviceSocketPath() } : {});
    // On macOS, reap browser trees whose supervisor was killed before it could sweep its own group.
    // This is the second containment layer, and it runs BEFORE the workspace sweep below rather than
    // after: `cleanWorkspaces` decides a workspace is abandoned because no broker answers for it and
    // deletes the directory, so cleaning first would delete the profile of a browser that is still
    // running out of it. Ownership is proved from the recorded leader start time and executable
    // before anything is signalled, so a reused process group id is reported and left alone.
    const orphans = managed && process.platform === "darwin"
      ? await (await import("./macos-orphans")).sweepOrphanedSessions().catch(() => undefined)
      : undefined;
    // Measured 13 September 2026: 417 workspaces and 7.2 GB left behind by brokers that were
    // stopped or killed, because the only thing that reclaimed them was a command nobody ran. A
    // managed broker is the one that outlives them all, so it sweeps when it starts. Only directories
    // whose owner does not answer go; a private broker started by a test keeps its own.
    const storage = managed ? await import("./workspace-storage") : undefined;
    const swept = storage ? await storage.cleanWorkspaces().catch(() => undefined) : undefined;
    // The egress sockets are swept on the same trigger and for the same reason: the managed broker
    // is the process that outlives every session, so it is the one that can reclaim what a killed
    // predecessor left behind.
    const sweptEgress = storage ? await storage.cleanEgress().catch(() => undefined) : undefined;
    console.log(JSON.stringify({ socket: broker.socket, managed,
      ...(swept ? { swept: swept.removed.length } : {}),
      ...(sweptEgress?.removed.length ? { sweptEgress: sweptEgress.removed.length } : {}),
      // Reported rather than silent: a reaped orphan means a supervisor died badly, and a refusal
      // means a group could not be proved Orbit's, which somebody should be able to see.
      ...(orphans && (orphans.swept.length || orphans.refused.length)
        ? { orphansReaped: orphans.swept.length, orphansRefused: orphans.refused.length } : {}) }));
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await broker.close();
      process.exit(0);
    };
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
  } else {
    const socket = process.env.ORBIT_SOCKET ?? serviceSocketPath();
    const observation = command === "session" && verb === "observe" ? observationOptions(process.argv.slice(5)) : undefined;
    let method: string;
    let params: unknown = {};
    if (command === "session" && verb === "create") throw new OrbitError("UNSUPPORTED", "Private session creation was removed. Use native-open with a registered applicationId and explicit workspace");
    if (command === "doctor") method = "doctor";
    else if (command === "views") {
      // Owner metadata deliberately does not inherit ORBIT_OWNER or permissive legacy flag removal.
      if (!invocationArguments.includes("--owner"))
        throw new OrbitError("OWNER_REQUIRED", "Use --owner views status for owner-only read-view metadata");
      if (invocationArguments.length !== 3 || invocationArguments[0] !== "--owner"
          || invocationArguments[1] !== "views" || invocationArguments[2] !== "status")
        throw new OrbitError("INVALID_REQUEST", "Use exactly --owner views status without other arguments or flags");
      method = "views.owner-status";
    }
    else if (command === "profiles") throw new OrbitError("UNSUPPORTED", "Browser profile APIs are retired. Orbit is desktop-only.");
    else if (command === "applications") {
      if (arg !== undefined) throw new OrbitError("INVALID_REQUEST", "Use applications [QUERY]");
      method = "applications.list"; params = verb === undefined ? {} : { query: verb };
    }
    else if (command === "native-open") {
      if (arg !== undefined) throw new OrbitError("INVALID_REQUEST", "Use native-open JSON|@FILE|-");
      const opening = (await import("./errors")).record(await actionDocument(verb));
      method = "native.open";
      params = { ...opening, requestId: Object.hasOwn(opening, "requestId")
        ? opening.requestId : process.env.ORBIT_REQUEST_ID ?? crypto.randomUUID() };
    }
    else if (command === "native-monitors") {
      if (verb !== undefined) throw new OrbitError("INVALID_REQUEST", "Use native-monitors without arguments");
      method = "native.monitors";
    }
    else if (command === "native-present") {
      if (arg !== undefined) throw new OrbitError("INVALID_REQUEST", "Use native-present JSON|@FILE|-");
      const presentation = (await import("./errors")).record(await actionDocument(verb));
      method = "native.present";
      params = { ...presentation, requestId: Object.hasOwn(presentation, "requestId")
        ? presentation.requestId : process.env.ORBIT_REQUEST_ID ?? crypto.randomUUID() };
    }
    else if (command === "native-candidates") {
      if (arg !== undefined || !verb || !/^[1-9][0-9]*$/.test(verb))
        throw new OrbitError("INVALID_REQUEST", "Use native-candidates WORKSPACE");
      method = "native.candidates"; params = { workspace: Number(verb) };
    }
    else if (command === "session" && verb === "handoff") {
      if (fourth !== undefined) throw new OrbitError("INVALID_REQUEST", "Use session handoff JSON|@FILE|-");
      const selected = (await import("./errors")).record(await actionDocument(arg));
      const { policy, wait, ...handoff } = selected;
      method = "session.create";
      params = { backend: "native", handoff, ...(policy === undefined ? {} : { policy }), ...(wait === undefined ? {} : { wait }),
        agentName: process.env.ORBIT_AGENT_NAME, taskName: process.env.ORBIT_TASK_NAME };
    }
    else if (command === "preview") throw new OrbitError("UNSUPPORTED", "Browser and private desktop viewers were removed");
    else if (command === "account" && verb === "save") throw new OrbitError("UNSUPPORTED", "Saved browser accounts are retired. Orbit is desktop-only.");
    else if (command === "session" && ["stop", "pause", "resume", "observe", "list", "journal"].includes(verb ?? "")) {
      if (mine && verb !== "stop") throw new OrbitError("INVALID_REQUEST", "--mine applies to session stop only");
      if (mine && arg !== undefined) throw new OrbitError("INVALID_REQUEST", "Use session stop --mine, or session stop ID, not both");
      method = observation?.mode === "metadata" ? "session.presence" : `session.${verb}`;
      params = mine ? { scope: "mine" } : { sessionId: arg };
    } else if (command === "act") {
      method = "session.act";
      params = { sessionId: verb, requestId: process.env.ORBIT_REQUEST_ID ?? crypto.randomUUID(), action: await actionDocument(arg) };
    } else throw new OrbitError("INVALID_REQUEST", "Use serve, status, clean, doctor, applications, native-monitors, native-present JSON|@FILE|-, native-candidates WORKSPACE, session handoff JSON|@FILE|-, session list/stop/pause/resume/observe/journal, or act ID JSON|@FILE|-");
    // A document read from stdin or disk may have blocked after the first gate.
    await usage.assertEnabled();
    // Explicit read-result delivery sampling, not cancellation or an atomic off/on
    // fence. Observe may already have capture/cursor effects. All action receipts
    // and embedded readback remain visible; unknown methods are not generalized.
    const readDelivery = new Set(["session.observe", "session.presence", "session.list", "session.journal",
      "applications.list", "native.monitors", "native.candidates", "doctor", "views.owner-status"]).has(method);
    let result: unknown;
    try { result = await call(socket, method, params); }
    catch (error) {
      if (readDelivery) await usage.assertEnabled();
      throw error;
    }
    // Check BEFORE creating any image artifact. Off after this point cannot
    // retroactively cancel a file write or stdout already handed to the caller.
    if (readDelivery) await usage.assertEnabled();
    await writeCliOutput({ ok: true, result: observation?.mode === "file" ? await saveObservation(result, observation.path) : result });
  }
} catch (error) {
  // An OrbitError carries a message meant for a person. Anything else used to be reported as the bare
  // string "Command failed", which on Windows meant a broker that would not start said nothing at all
  // about why. The real message is kept, trimmed, because a diagnosable failure is worth more than a
  // uniform one. ORBIT_DEBUG=1 adds the stack for the case where the message alone is not enough.
  const message = error instanceof OrbitError ? error.message
    : `Command failed: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]?.slice(0, 300)}`;
  const code = error instanceof OrbitError ? error.code : "CLI_ERROR";
  const diagnosticId = error instanceof OrbitError ? error.diagnosticId : undefined;
  if (!process.env.ORBIT_DEBUG && process.stderr.isTTY && commandLanguage() === "ar")
    console.error(arabicCliError(code, message, diagnosticId));
  else
    console.error(JSON.stringify({ ok: false, error: { code, diagnosticId,
      message,
      ...(process.env.ORBIT_DEBUG && error instanceof Error && error.stack ? { stack: error.stack.split("\n").slice(0, 8) } : {}) } }));
  process.exitCode = 1;
}
