// Match only messages authored by the command itself. Preserve diagnostic
// evidence and messages received from other processes in their original form.
const argumentHints: Readonly<Record<string, string>> = {
  "Set ORBIT_CONVERSATION_ID and use vision list|check|compare - with JSON on stdin": "حدد ORBIT_CONVERSATION_ID، واستخدم vision list|check|compare - مع مستند JSON عبر الإدخال القياسي.",
  "Use guide --share-window|--share-stream - without owner privileges": "استخدم guide --share-window|--share-stream - دون صلاحيات المستخدم المالك.",
  "Set ORBIT_CONVERSATION_ID for guidance": "حدد ORBIT_CONVERSATION_ID لطلب الإرشاد.",
  "Set ORBIT_CONVERSATION_ID for this conversation, or use usage on|off|status ID": "حدد ORBIT_CONVERSATION_ID لهذه المحادثة أو استخدم usage on|off|status ID.",
  "Use usage on|off|status [ID]": "استخدم usage on|off|status [ID].",
  "Use native-prepare ABSOLUTE_EMPTY_PRIVATE_DIRECTORY [--plugin-manifest ABSOLUTE_PRIVATE_JSON]": "استخدم native-prepare ABSOLUTE_EMPTY_PRIVATE_DIRECTORY [--plugin-manifest ABSOLUTE_PRIVATE_JSON].",
  "Use native-refresh [--plugin-manifest ABSOLUTE_PRIVATE_JSON] [--if-configured]": "استخدم native-refresh [--plugin-manifest ABSOLUTE_PRIVATE_JSON] [--if-configured].",
  "Use native-check": "استخدم native-check دون وسائط.",
  "Native check requires Linux and Hyprland": "يتطلب فحص التحكم في التطبيقات الأصلية Linux وHyprland.",
  "Use native-plugin status|load|unload|resume ABSOLUTE_PREPARATION_DIRECTORY": "استخدم native-plugin status|load|unload|resume ABSOLUTE_PREPARATION_DIRECTORY.",
  "Use native-settings without action or configuration arguments": "استخدم native-settings دون تمرير إجراء أو إعداد.",
  "Use update activate VERSION": "استخدم update activate VERSION.",
  "Use update status|on|off|check|stage|run|activate VERSION|prune": "استخدم update status|on|off|check|stage|run|activate VERSION|prune.",
  "Use autostart enable PATH|disable|status": "استخدم autostart enable PATH|disable|status.",
  "Private session creation was removed. Use native-open with a registered applicationId and explicit workspace": "أزيل إنشاء الجلسات الخاصة. استخدم native-open مع معرف تطبيق مسجل ومساحة عمل محددة.",
  "Use --owner views status for owner-only read-view metadata": "استخدم --owner views status لعرض بيانات نوافذ القراءة المتاحة للمستخدم المالك.",
  "Use exactly --owner views status without other arguments or flags": "استخدم --owner views status دون وسائط أو خيارات أخرى.",
  "Browser profile APIs are retired. Orbit is desktop-only.": "أزيلت واجهة ملفات تعريف المتصفح. يعمل أوربت مع تطبيقات سطح المكتب.",
  "Use applications [QUERY]": "استخدم applications [QUERY].",
  "Use native-open JSON|@FILE|-": "استخدم native-open JSON|@FILE|-.",
  "Use native-monitors without arguments": "استخدم native-monitors دون وسائط.",
  "Use native-present JSON|@FILE|-": "استخدم native-present JSON|@FILE|-.",
  "Use native-candidates WORKSPACE": "استخدم native-candidates WORKSPACE.",
  "Use session handoff JSON|@FILE|-": "استخدم session handoff JSON|@FILE|-.",
  "Browser and private desktop viewers were removed": "أزيلت نوافذ متابعة المتصفح وأسطح المكتب الخاصة.",
  "Saved browser accounts are retired. Orbit is desktop-only.": "أزيلت ميزة حفظ حسابات المتصفح. يعمل أوربت مع تطبيقات سطح المكتب.",
  "--mine applies to session stop only": "يعمل الخيار --mine مع session stop فقط.",
  "Use session stop --mine, or session stop ID, not both": "اختر session stop --mine أو session stop ID.",
  "Use serve, status, clean, doctor, applications, native-monitors, native-present JSON|@FILE|-, native-candidates WORKSPACE, session handoff JSON|@FILE|-, session list/stop/pause/resume/observe/journal, or act ID JSON|@FILE|-": "الأمر غير معروف. اعرض الأوامر المتاحة باستخدام sbar-orbit --help.",
  "The action document from standard input exceeds 1 MiB.": "يتجاوز مستند الإجراء من الإدخال القياسي 1 ميبيبايت.",
  "Could not read action document from standard input": "تعذرت قراءة مستند الإجراء من الإدخال القياسي.",
  "Nonblocking action-file input is unavailable; use standard input with a bare -": "القراءة دون حجب غير متاحة لملف الإجراء. استخدم الإدخال القياسي بتمرير -.",
};

export function arabicCliError(code: string, message: string, diagnosticId?: string): string {
  const heading = diagnosticId === undefined ? code : `${code} (${diagnosticId})`;
  const text = Object.hasOwn(argumentHints, message) ? argumentHints[message] : undefined;
  return text ? `${heading}\n${text}` : `${heading}\nتعذر تنفيذ الأمر.\n${message}`;
}

export const arabicReadiness: Readonly<Record<string, string>> = {
  NO_COMPOSITOR: "تعذر الاتصال بمدير عرض Hyprland.",
  AMBIGUOUS_COMPOSITOR: "تستجيب أكثر من جلسة Hyprland. حدد الجلسة المطلوبة.",
  COMPOSITOR_NOT_RESTARTED: "إصدار Hyprland المثبت يختلف عن الإصدار قيد التشغيل.",
  NOT_CONFIGURED: "لم يسجل أوربت إعدادا للتحكم في التطبيقات الأصلية.",
  PLAN_STALE: "إعداد التحكم المجهز يحتاج إلى تحديث.",
  PLUGIN_BUILD_MISSING: "لا يوجد سجل لبناء إضافة أوربت.",
  PLUGIN_ABI_MISMATCH: "إضافة أوربت لا تطابق إصدار Hyprland قيد التشغيل.",
  PLUGIN_SOURCE_CHANGED: "مصدر الإضافة الحالية يختلف عن مصدر الإضافة المبنية.",
  PLUGIN_NOT_LOADED: "إضافة أوربت غير محملة.",
  PLUGIN_STATUS_FAILED: "تعذر فحص الإضافة المحملة.",
  ENVIRONMENT_STALE: "بيئة مدير الجلسات لا تطابق بيئة Hyprland الحالية.",
};
