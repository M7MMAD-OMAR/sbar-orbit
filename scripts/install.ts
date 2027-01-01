import { join } from "node:path";
import { runInstall, stepTitles, type StepRecord } from "../src/install";
import { arabicOfferings, InstallDisplay, offerings, supportsDisplay, type StepView } from "../src/install-ui";
import { requireResourceBudget } from "../src/resource-budget";
import { connectorConfigDirectory } from "../src/service";
import { commandName } from "../src/local-install";
import { parseHosts } from "../src/host-registration";
import { commandLanguage } from "../src/command-language";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const json = flag("--json");
const arabic = !json && commandLanguage() === "ar";
const text = (english: string, translated: string) => arabic ? translated : english;

if (flag("--help") || flag("-h")) {
  console.log(text(`Usage: sbar-orbit install [options]

  --managed         Linux: adopt a release into the versioned update layout
  --prefix PATH     Where the sbar-orbit command is linked (default ~/.local)
  --no-service      Write nothing into systemd and start nothing
  --dry-run         Report every step without changing anything
  --reinstall-deps  Run bun install even when dependencies already resolve
  --native          Unavailable: private desktop runtimes were removed
  --connect HOSTS   Register Orbit: auto or claude,codex,hermes (preserves other settings)
  --json            Print the report only, for a script rather than a person
  --plain           One line per step, no repainting`, `الاستخدام: sbar-orbit install [options]

  --managed         اعتماد الإصدار ضمن نظام التحديث على Linux
  --prefix PATH     تحديد موضع رابط أمر sbar-orbit (الافتراضي: ~/.local)
  --no-service      تجاوز تثبيت الخدمة وتشغيلها
  --dry-run         عرض الخطوات من دون تنفيذها
  --reinstall-deps  إعادة تثبيت التبعيات عبر Bun
  --native          خيار غير متاح بعد إزالة بيئة سطح المكتب الخاصة
  --connect HOSTS   ربط أوربت بالمضيفين؛ استخدم auto أو claude,codex,hermes
  --json            إخراج التقرير بصيغة JSON
  --plain           عرض كل خطوة في سطر دون إعادة رسم الشاشة`));
  process.exit(0);
}
/** One line a person can copy. The values come from the step that wrote the file, not from a guess. */
function connectorCommand(report: { steps: { id: string; data?: Record<string, unknown> }[] }) {
  const written = report.steps.find(step => step.id === "connector")?.data as { configuration?: { mcpServers: { orbit: unknown } } } | undefined;
  const server = written?.configuration?.mcpServers.orbit;
  // Quoting is asked of the platform once, for both branches. The Windows fix used to live only on
  // the fallback below, which is the branch almost nobody reaches: every SUCCESSFUL install printed
  // the line above it, wrapped in POSIX single quotes that cmd.exe does not process at all, so a
  // person copying it handed the tool a literal `'{"command":...` with the JSON unparsed.
  if (server) return `claude mcp add-json orbit ${quoteForShell(JSON.stringify(server))}`;
  // The fallback names the file this platform actually writes, and reads it the way this platform
  // reads one. A hardcoded `~/.config/...` and `$(cat ...)` printed on Windows would tell a person to
  // read a file that is not there with a shell they are not running.
  const path = join(connectorConfigDirectory(), "mcp.json");
  // cmd.exe has no command substitution, so there is no one-liner equivalent of `$(cat ...)`: a
  // pasted `%(type ...)%` would reach the tool literally. PowerShell does have one, and naming the
  // shell it needs is better than inventing a flag for a tool this project does not own.
  return process.platform === "win32"
    ? `powershell -c "claude mcp add-json orbit (Get-Content -Raw '${path}')"`
    : `claude mcp add-json orbit "$(cat ${path})"`;
}

/**
 * A JSON document as one pasteable argument, quoted for the shell this platform gives a person.
 *
 * POSIX single quotes are literal, so JSON's double quotes pass through untouched. cmd.exe has no
 * single quoting at all and strips nothing, so the argument is wrapped in double quotes and the
 * document's own double quotes are doubled, which is how cmd escapes one inside a quoted argument.
 */
function quoteForShell(value: string) {
  return process.platform === "win32" ? `"${value.replace(/"/g, '""')}"` : `'${value}'`;
}

const plain = flag("--plain") || json;
let connect: ReturnType<typeof parseHosts> | undefined;
try { if (flag("--connect")) connect = parseHosts(value("--connect") ?? ""); }
catch {
  console.error(text("Use --connect auto or a comma-separated list of claude,codex,hermes",
    "استخدم --connect auto أو قائمة مضيفين تفصل بينهم فاصلة من claude,codex,hermes."));
  process.exit(64);
}

// The same budget every other Orbit entry point runs inside. An installer that stepped around it
// would be the one command in the project that can take the desktop down.
await requireResourceBudget();

const arabicStepTitles: Record<string, string> = {
  prerequisites: "فحص المتطلبات", dependencies: "تجهيز تبعيات المشروع", native: "فحص خيار بيئة سطح المكتب الخاصة",
  launcher: "ربط أمر sbar-orbit", service: "تثبيت خدمة مدير الجلسات وعناصر سطح المكتب",
  connector: "كتابة إعدادات ربط الوكيل", verify: "التحقق من استجابة مدير الجلسات", hosts: "ربط مضيفي الوكلاء",
};
const arabicDetails: Record<string, string> = {
  "everything this step can see is present": "المتطلبات التي شملها الفحص متوفرة",
  "already resolved": "التبعيات متوفرة",
  "would run bun install --frozen-lockfile --ignore-scripts": "تشغيل bun install --frozen-lockfile --ignore-scripts",
  "bun install failed": "تعذر تثبيت التبعيات عبر Bun",
  "frozen lockfile, no lifecycle scripts": "استخدم ملف القفل من دون تشغيل سكربتات دورة الحياة",
  "Private desktop runtime removed; original native applications use the owner compositor": "تعمل التطبيقات الأصلية في بيئة سطح المكتب المعتادة بعد إزالة البيئة الخاصة",
  "Private desktop runtimes were removed. Only original native applications on the owner desktop are supported.": "أزيل دعم بيئات سطح المكتب الخاصة. تتوفر التطبيقات الأصلية على سطح المكتب المعتاد.",
  "would register and start an account-specific Orbit logon task": "تسجيل مهمة أوربت لهذا الحساب وتشغيلها عند تسجيل الدخول",
  "would write units and enable the broker": "كتابة وحدات الخدمة وتمكين مدير الجلسات",
  "would ask the broker for a doctor report": "طلب تقرير تشخيص من مدير الجلسات",
  "not requested; --connect auto registers detected agent hosts": "لم يطلب الربط. استخدم --connect auto لربط المضيفين المكتشفين",
  "installation failed; host settings left unchanged": "تعذر التثبيت. إعدادات المضيف كما هي",
  "no answer from the managed broker": "لم يستجب مدير الجلسات المثبت",
  "the broker service did not come up": "تعذر تشغيل خدمة مدير الجلسات",
  "running": "قيد التشغيل",
  "running, and starts with your desktop": "قيد التشغيل ويبدأ مع سطح المكتب",
  "running, and starts when you log in": "قيد التشغيل ويبدأ عند تسجيل الدخول",
  "installed and starts when you log in": "تم التثبيت ويبدأ عند تسجيل الدخول",
};
const arabicRemedies: Record<string, string> = {
  "dependencies-missing": "شغل أمر تثبيت التبعيات من مجلد أوربت واقرأ نتيجته.",
  "prefix-not-on-path": "استخدم المسار الكامل للأمر لأن مجلد التشغيل غير مدرج في PATH.",
  "logon-task-refused": "تعذر تسجيل مهمة أوربت أو تشغيلها. افحص سجل برنامج جدولة المهام لمعرفة السبب.",
  "launch-agent-refused": "كتب المثبت ملف خدمة المستخدم وتعذر تحميله. شغل أمر التحميل واقرأ نتيجته.",
  "no-lingering": "يبدأ أوربت مع سطح المكتب. استمرار تشغيله بعد تسجيل الخروج يتطلب تفعيل lingering بصلاحيات مرتفعة.",
  "broker-did-not-start": "تم تثبيت خدمة مدير الجلسات وتعذر تشغيلها. افحص نتيجة أمر حالة الخدمة.",
  "broker-silent": "تم تثبيت خدمة مدير الجلسات ولم يستجب اتصالها. افحص حالة الخدمة لمعرفة السبب.",
  "no-systemd-user-session": "سجل الدخول إلى سطح المكتب لتوفير جلسة مستخدم systemd قبل إعادة التثبيت.",
  "incomplete-source": "ملفات أوربت المطلوبة غير مكتملة. فك حزمة إصدار كاملة أو استنسخ المستودع مجددا.",
};
const stepTitle = (id: string, title: string) => arabic && Object.hasOwn(arabicStepTitles, id) ? arabicStepTitles[id] ?? title : title;
const detailText = (detail: string) => arabic && Object.hasOwn(arabicDetails, detail) ? arabicDetails[detail] ?? detail : detail;
const views: StepView[] = stepTitles.map(step => ({ ...step, title: stepTitle(step.id, step.title), state: "pending", detail: "", elapsedMs: 0 }));
const display = new InstallDisplay(line => { if (!json) process.stdout.write(line); }, !plain && supportsDisplay(), arabic);
const notes = arabic ? arabicOfferings : offerings;
let offering = 0;
const rotate = setInterval(() => { display.setNote(notes[offering++ % notes.length]!); }, 3400);
display.setNote(notes[0]!);
display.start(views);

const report = await runInstall({
  managed: flag("--managed"),
  prefix: value("--prefix"),
  service: !flag("--no-service"),
  dryRun: flag("--dry-run"),
  reinstallDependencies: flag("--reinstall-deps"),
  native: flag("--native"),
  connect,
  onStep(id, state, record?: StepRecord) {
    const view = views.find(entry => entry.id === id);
    if (!view) return;
    view.state = state === "running" ? "running" : state;
    if (record) { view.detail = detailText(record.detail); view.elapsedMs = record.elapsedMs; }
    display.update(views);
  },
}).finally(() => clearInterval(rotate));

display.stop();

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const command = report.steps.find(step => step.id === "launcher")?.state === "done" ? report.launcher : join(report.source, "bin", commandName());
  if (report.installed) {
    display.summary(report.dryRun ? text("Nothing was changed. This is what the run would do.", "هذه معاينة لخطوات التثبيت. لم تتغير إعدادات الجهاز.") : text("Orbit is installed.", "تم تثبيت أوربت."), [
      text("  Application mode:  original native apps on numbered workspaces", "  وضع التطبيقات: تطبيقات أصلية في مساحات عمل مرقمة"),
      `  ${text("Native prerequisites", "متطلبات التشغيل الأصلي")}: ${report.capabilities.nativeSessions ? text("present", "متوفرة") : text("not found on this machine", "غير متوفرة على هذا الجهاز")}`,
      "",
      text("  Try it:", "  للتجربة:"),
      `    ${command} status`,
      `    ${command} native-candidates 2`,
      `    ${command} applications`,
      "",
      ...(connect ? [text("  Agent hosts:", "  مضيفو الوكلاء:"), `    ${detailText(report.steps.find(step => step.id === "hosts")?.detail ?? text("not configured", "لم يضبط الربط"))}`,
        ...(report.hostsConnected ? [text("    Restart configured hosts to load Orbit tools.", "    أعد تشغيل المضيفين الذين ربطتهم لتحميل أدوات أوربت.")]
          // A refused host is not a broken install, and saying so here is the difference between a
          // person restarting their agent and a person reinstalling something that already works.
          : [text("    Orbit is installed and running; only the host's own settings were left alone.", "    أوربت مثبت ويعمل. بقيت إعدادات المضيف كما هي."),
            text("    Remove or rename its existing `orbit` entry and rerun to connect it.", "    أعد تسمية إدخال orbit الحالي أو احذفه، ثم أعد المحاولة لربط المضيف.")])]
        : [text("  Give an agent host the connector:", "  لربط مضيف الوكيل:"), `    ${connectorCommand(report)}`]),
    ], report.remedies.length || !report.hostsConnected ? "warn" : "good");
  } else {
    const failed = report.steps.filter(step => step.state === "failed");
    display.summary(text("Orbit is not installed.", "تعذر تثبيت أوربت."), failed.map(step => `  ${stepTitle(step.id, step.title)}: ${detailText(step.detail)}`), "bad");
  }
  if (report.remedies.length) {
    // Elevation first, because that is the part nobody here can do, and each one carries its command
    // on its own line so it can be copied without editing.
    const lines: string[] = [];
    for (const remedy of [...report.remedies].sort((a, b) => Number(b.needsElevation) - Number(a.needsElevation))) {
      const explanation = arabic && Object.hasOwn(arabicRemedies, remedy.id) ? arabicRemedies[remedy.id] ?? remedy.message : remedy.message;
      lines.push(`  ${remedy.needsElevation ? text("needs a package manager", "يتطلب مدير الحزم") : text("yours to decide", "يتطلب قرارك")}: ${explanation}`);
      if (remedy.command) lines.push(`      ${remedy.command}`);
    }
    display.summary(text("Left for you, because it needs a package manager or a decision:", "خطوات تتطلب قرارك أو استخدام مدير الحزم:"), lines, "warn");
  }
  display.summary(text("What this run did not check:", "حدود التحقق:"), [
    `  ${text(report.verified, "يشمل التحقق خطوات التثبيت فقط. اختبارات الموارد وسلوك التطبيقات وعرض سطح المكتب موثقة في docs/validation.md.")}`,
  ], "warn");
}

process.exitCode = report.installed ? 0 : 1;
