import { commandLanguage } from "./command-language";

// Keep command syntax on its own line so bidirectional terminal rendering
// does not reorder a flag, path, or placeholder next to Arabic prose.
const commonCommands = [
  ["install [--dry-run] [--json]", "Install Orbit or inspect the proposed steps.", "ثبت أوربت أو اعرض خطوات التثبيت قبل تنفيذها."],
  ["preflight", "Check installation prerequisites.", "افحص متطلبات التثبيت."],
  ["serve [--managed-socket]", "Start the session manager with shared resource limits.", "شغل مدير الجلسات ضمن حدود الموارد المشتركة."],
  ["status [--watch] [--json]", "Show status or watch for changes.", "اعرض الحالة أو تابع تغيراتها."],
  ["doctor [--report]", "Inspect the running service or report host capabilities.", "افحص الخدمة الحالية أو اعرض إمكانات الجهاز."],
  ["diagnostics", "Prepare a local diagnostic report and an issue link.", "أنشئ تقرير تشخيص محليا ورابطا لفتح بلاغ."],
  ["clean", "Clean up leftover workspace storage.", "نظف ملفات مساحات العمل المتبقية."],
  ["update status|on|off|check|stage|run|activate VERSION|prune", "Inspect or manage updates. Activation checks for active work.", "اعرض التحديثات أو أدرها. يتحقق أوربت من العمل الجاري قبل التفعيل."],
  ["connector-config [--no-launcher]", "Print MCP configuration for an agent host.", "اطبع إعدادات MCP لمضيف الوكيل."],
  ["mcp [--bound|--watch]", "Run the MCP adapter over standard input and output.", "شغل موصل MCP عبر الإدخال والإخراج القياسيين."],
  ["usage on|off|status [CONVERSATION_ID]", "Control Orbit usage for this conversation.", "أدر استخدام أوربت في هذه المحادثة."],
] as const;

const linuxCommands = [
  ["service install|uninstall", "Install or remove the user service.", "ثبت خدمة المستخدم أو أزلها."],
  ["autostart status|enable|disable", "Manage startup with the desktop session.", "أدر بدء التشغيل عند دخول جلسة سطح المكتب."],
  ["panel | settings", "Open the session panel or its settings.", "افتح لوحة الجلسات أو إعداداتها."],
  ["config list|search WORD|get KEY|set KEY VALUE", "Inspect or edit panel settings.", "اعرض إعدادات اللوحة أو عدلها."],
  ["native-settings", "Open the controls for authorization and the action log.", "افتح إعدادات أذونات التحكم وسجل الإجراءات."],
  ["native-prepare DIR [--plugin-manifest FILE]", "Prepare native control for the current compositor.", "جهز التحكم في التطبيقات الأصلية لمدير العرض الحالي."],
  ["native-refresh [--plugin-manifest FILE] [--if-configured]", "Refresh the binding to the running compositor.", "حدث الربط بمدير العرض قيد التشغيل."],
  ["native-check", "Check the compositor, preparation and loaded plugin.", "افحص مدير العرض وإعداد التحكم والإضافة المحملة."],
  ["native-plugin status|load|unload|resume DIR", "Inspect or manage the prepared native plugin.", "افحص إضافة التحكم المجهزة أو أدرها."],
  ["native-leases [release LEASE_ID]", "List leases or release a lease whose worker has exited.", "اعرض حجوزات التحكم أو حرر حجزا بعد خروج العملية المسؤولة عنه."],
  ["applications [QUERY]", "Find installed applications and their registered IDs.", "ابحث عن التطبيقات المثبتة ومعرفاتها المسجلة."],
  ["native-monitors | native-candidates WORKSPACE", "List displays or candidate windows on a numbered workspace.", "اعرض الشاشات أو النوافذ المرشحة في مساحة عمل مرقمة."],
  ["native-open JSON|@FILE|-", "Open an installed application on a numbered workspace.", "افتح تطبيقا مثبتا في مساحة عمل مرقمة."],
  ["native-present JSON|@FILE|-", "Show a workspace on a selected display with owner authorization.", "اعرض مساحة عمل على شاشة محددة بإذن المستخدم."],
  ["session handoff JSON|@FILE|-", "Request explicit control of an existing application.", "اطلب إذنا صريحا للتحكم في تطبيق مفتوح."],
  ["session list | session stop [ID|--mine]", "List or stop sessions.", "اعرض الجلسات أو أوقفها."],
  ["session pause|resume|journal ID", "Pause or resume actions, or read the session journal.", "أوقف إجراءات الجلسة مؤقتا أو استأنفها أو اقرأ سجلها."],
  ["session observe ID [--metadata|--output FILE]", "Observe the session or save its captured image.", "راقب الجلسة أو احفظ الصورة الملتقطة."],
  ["act ID JSON|@FILE|-", "Send an action to an authorized session.", "أرسل إجراء إلى جلسة لديك إذن بالتحكم فيها."],
  ["--owner views status", "Inspect read-view metadata as the owner.", "اعرض بيانات نوافذ القراءة بصفتك المستخدم المالك."],
  ["vision list|check|compare -", "Inspect explicitly configured local vision models.", "افحص نماذج الرؤية المحلية التي حددت إعداداتها."],
  ["guide --share-window|--share-stream -", "Request guidance with explicit window sharing.", "اطلب إرشادا مع مشاركة النافذة بإذن صريح."],
] as const;

export function cliHelp(language: "en" | "ar", platform: NodeJS.Platform): string {
  const arabic = language === "ar";
  const lines = [arabic ? "صبار أوربت | التحكم في تطبيقات سطح المكتب" : "Sbar Orbit | Desktop application control"];
  for (const [syntax, english, translated] of commonCommands) lines.push(`\n  sbar-orbit ${syntax}`, `    ${arabic ? translated : english}`);
  if (platform === "linux") {
    lines.push(arabic ? "\nأوامر سطح المكتب على Linux" : "\nLinux desktop commands");
    for (const [syntax, english, translated] of linuxCommands) lines.push(`\n  sbar-orbit ${syntax}`, `    ${arabic ? translated : english}`);
    lines.push(arabic ? "\nيتطلب فتح التطبيقات الأصلية Hyprland. ويتطلب التحكم إضافة مجهزة تطابق الإصدار قيد التشغيل."
      : "\nNative application opening requires Hyprland. Control requires a prepared plugin matching the running compositor.");
  } else {
    if (platform === "win32") {
      lines.push("\n  sbar-orbit autostart status|enable PATH|disable",
        arabic ? "    سجل مهمة بدء التشغيل عند تسجيل الدخول أو أزلها أو افحص حالتها."
          : "    Register, remove, or inspect the per-user logon task.");
    }
    lines.push(arabic ? "\nتتوفر أوامر إدارة الخدمة والتشخيص. التحكم في التطبيقات الأصلية غير متاح على هذا النظام."
      : "\nService management and diagnostics are available. Native application control is unavailable on this platform.");
  }
  lines.push("\n  ORBIT_SOCKET", arabic ? "    يحدد مقبس مدير الجلسات." : "    Select the session manager socket.",
    "  ORBIT_CONVERSATION_ID", arabic ? "    اربط استخدام CLI وMCP بالمحادثة نفسها." : "    Share CLI and MCP usage state for this conversation.",
    "  ORBIT_LANG=ar | ORBIT_LANG=en", arabic ? "    اختر لغة نصوص الأوامر الموجهة للقارئ." : "    Select the language for human-facing command text.");
  return lines.join("\n");
}

if (import.meta.main) console.log(cliHelp(commandLanguage(), process.platform));
