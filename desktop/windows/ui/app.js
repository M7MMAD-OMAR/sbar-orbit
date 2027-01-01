'use strict';
(() => {
  const arabic = {
    subtitle: 'تطبيق Windows المكتبي',
    language: 'اللغة',
    systemLanguage: 'لغة النظام',
    notice: 'التحكم في التطبيقات غير متاح على Windows حاليا.',
    noticeDetail: 'من هذه النافذة يمكنك إدارة تثبيت Orbit وتشخيص مشكلاته والتحقق من تحديثاته.',
    installation: 'تثبيت Orbit',
    installationDetail: 'يثبت Orbit على حساب المستخدم، وتبقى جلسات الوكلاء وملفات تعريف المتصفح والتطبيقات كما هي.',
    status: 'تحديث الحالة',
    doctor: 'تشخيص المشكلات',
    showVersion: 'عرض معلومات الإصدار',
    connectorConfig: 'عرض إعدادات MCP',
    updates: 'التحديثات التلقائية',
    updatesDetail: 'يجهز Orbit تحديثات التطبيق وأدوات سطر الأوامر معا. ينتظر التفعيل اجتياز فحوص سلامة الجلسات. تجري تحديثات الخلفية من دون فتح نافذة Orbit أو نقل التركيز إليها.',
    updateStatus: 'عرض حالة التحديث',
    updateCheck: 'التحقق من التحديثات',
    updatesOn: 'تفعيل التحديثات التلقائية',
    updatesOff: 'إيقاف التحديثات التلقائية',
    prerequisites: 'المثبت والتطبيق بلا توقيع رقمي. يلزم تثبيت Microsoft WebView2 Evergreen بصورة منفصلة قبل تشغيل Orbit.',
    resultTitle: 'نتيجة الإجراء',
  };
  const messages = {
    en: {
      loadingVersion: 'Loading version',
      version: 'Version',
      versionUnavailable: 'Version unavailable',
      working: 'Working',
      complete: 'Complete',
      unavailable: 'Action unavailable',
      ready: 'Ready.',
      failed: 'Orbit could not complete this action. Check the installation status or run diagnostics.',
    },
    ar: {
      loadingVersion: 'جار تحميل الإصدار',
      version: 'الإصدار',
      versionUnavailable: 'الإصدار غير متاح',
      working: 'جار التنفيذ',
      complete: 'اكتمل الإجراء',
      unavailable: 'تعذر تنفيذ الإجراء',
      ready: 'جاهز.',
      failed: 'تعذر تنفيذ الإجراء. تحقق من حالة التثبيت أو شغل أداة التشخيص.',
    },
  };
  const allowed = new Set(['version', 'status', 'doctor', 'update-status', 'update-check', 'updates-on', 'updates-off', 'connector-config']);
  const language = document.getElementById('language');
  const result = document.getElementById('result');
  const resultMessage = document.getElementById('result-message');
  const status = document.getElementById('busy');
  const versionLabel = document.getElementById('version-label');
  const versionNumber = document.getElementById('version-number');
  const copy = [...document.querySelectorAll('[data-copy]')].map(element => ({
    element,
    english: element.textContent,
  }));
  const buttons = document.querySelectorAll('[data-command]');
  const languageKey = 'orbit.language';
  let sequence = 0;
  let pending = null;
  let statusKey = '';
  let resultKey = 'ready';
  let versionKey = 'loadingVersion';

  function render() {
    const preferred = language.value === 'system' ? navigator.language : language.value;
    const locale = /^ar(?:-|$)/i.test(preferred) ? 'ar' : 'en';
    const strings = messages[locale];
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    for (const { element, english } of copy) {
      element.textContent = locale === 'ar' ? arabic[element.dataset.copy] : english;
    }
    status.textContent = statusKey ? strings[statusKey] : '';
    resultMessage.textContent = resultKey ? strings[resultKey] : '';
    resultMessage.hidden = !resultKey;
    versionLabel.textContent = strings[versionKey];
  }

  try {
    const saved = window.localStorage.getItem(languageKey);
    if (saved === 'ar' || saved === 'en' || saved === 'system') language.value = saved;
  } catch {
    // Language switching remains available when the WebView cannot store preferences.
  }
  language.addEventListener('change', () => {
    try { window.localStorage.setItem(languageKey, language.value); } catch {}
    render();
  });
  window.addEventListener('languagechange', render);

  function invoke(command) {
    if (!allowed.has(command) || pending !== null) return;
    pending = String(++sequence);
    statusKey = 'working';
    render();
    buttons.forEach(button => { button.disabled = true; });
    window.chrome.webview.postMessage({ id: pending, command });
  }
  buttons.forEach(button => button.addEventListener('click', () => invoke(button.dataset.command)));
  window.chrome.webview.addEventListener('message', event => {
    const value = event.data;
    if (pending === null || !value || typeof value !== 'object' || value.id !== pending) return;
    statusKey = value.ok ? 'complete' : 'unavailable';
    resultKey = value.ok ? '' : 'failed';
    result.textContent = value.ok ? JSON.stringify(value.result, null, 2) : '';
    result.hidden = !value.ok;
    if (value.command === 'version') {
      const version = value.ok && value.result?.version;
      versionKey = version ? 'version' : 'versionUnavailable';
      versionNumber.textContent = version ? String(version) : '';
      versionNumber.hidden = !version;
    }
    pending = null;
    buttons.forEach(button => { button.disabled = false; });
    render();
  });
  invoke('version');
})();
