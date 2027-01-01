import { renderToString } from 'react-dom/server';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import App from '../src/App';
import { pagePath } from '../src/locale';
const file = new URL('../dist/index.html', import.meta.url);
const template = await readFile(file, 'utf8');
const origin = 'https://orbit.sbarah.com';
for (const view of ['home', 'docs'] as const) {
  const en = `${origin}${pagePath('en', view)}`;
  const ar = `${origin}${pagePath('ar', view)}`;
  const alternates = `<link rel="alternate" hreflang="en" href="${en}" /><link rel="alternate" hreflang="ar" href="${ar}" /><link rel="alternate" hreflang="x-default" href="${en}" />`;
  for (const locale of ['en', 'ar'] as const) {
    const path = pagePath(locale, view);
    const url = `${origin}${path}`;
    let page = template.replace('<html lang="en">', `<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}">`)
      .replace(`property="og:url" content="${origin}/"`, `property="og:url" content="${url}"`)
      .replace(`rel="canonical" href="${origin}/"`, `rel="canonical" href="${url}"`);
    if (view === 'docs') {
      const title = locale === 'ar' ? 'توثيق صبار أوربت' : 'Sbar Orbit documentation';
      const description = locale === 'ar'
        ? 'ثبت أوربت وافتح تطبيقك الأول. راجع إعداد الربط مع الوكلاء وأوامر التحكم في الجلسات.'
        : 'Install Orbit, open your first application, connect an agent, and look up session commands.';
      page = page.replace(/<title>.*?<\/title>/, `<title>${title}</title>`)
        .replace(/(<meta name="description" content=")[^"]+/, `$1${description}`)
        .replace(/(<meta property="og:title" content=")[^"]+/, `$1${title}`)
        .replace(/(<meta property="og:description" content=")[^"]+/, `$1${description}`);
    } else if (locale === 'ar') {
      page = page.replace(/<title>.*?<\/title>/, '<title>صبار أوربت | تطبيقات أصلية على سطح المكتب المحدد</title>')
        .replace(/(<meta name="description" content=")[^"]+/, '$1افتح تطبيقاتك الأصلية على Fedora 44 مع Hyprland. يبدأ الإدخال والتقاط الشاشة بتسليم صريح، وتحتاج كل مهمة إلى التحقق من نتيجتها. لا توجد آليات تشغيل للأنظمة الأخرى. مشروع مفتوح المصدر.')
        .replace(/(<meta property="og:title" content=")[^"]+/, '$1تطبيقات أصلية على سطح المكتب المحدد.')
        .replace(/(<meta property="og:description" content=")[^"]+/, '$1افتح تطبيقاتك الأصلية على Fedora 44 مع Hyprland. يبدأ الإدخال والتقاط الشاشة بتسليم صريح، وتحتاج كل مهمة إلى التحقق من نتيجتها.');
    }
    page = page.replace('</head>', `${alternates}<meta property="og:locale" content="${locale === 'ar' ? 'ar_AR' : 'en_US'}" /></head>`);
    page = page.replace('<div id="root"></div>', `<div id="root">${renderToString(<App locale={locale} page={view} />)}</div>`);
    const directory = new URL(`../dist${path}`, import.meta.url);
    await mkdir(directory, { recursive: true });
    await writeFile(new URL('index.html', directory), page);
  }
}
await writeFile(new URL('../dist/404.html', import.meta.url), template.replace(/<title>.*?<\/title>/, '<title>Page not found | Sbar Orbit</title>').replace('</head>', '<meta name="robots" content="noindex" /></head>').replace(/<link rel="canonical"[^>]+>/, '').replace('<div id="root"></div>', '<div id="root"><main class="not-found"><h1>Page not found / الصفحة غير موجودة</h1><a href="/">English</a> · <a href="/ar/" lang="ar">العربية</a></main></div>'));
console.log('Prerendered English and Arabic home and documentation routes.');
