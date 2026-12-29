import { theme } from '@mempengy/themes/active';

// oxlint-disable-next-line user-scopes/no-module-state -- the app's own theme, set once at start-up.
let themeTokensCss = '';

/** Supplies the Vite-prepared theme tokens in the desktop process. Headless callers use the safe empty default. */
export function initializeOAuthThemeTokens(css: string): void {
  themeTokensCss = css;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const PENGY_MARK_SVG = `
<svg class="pengy" width="52" height="52" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <path d="M9.5 26.2C6.5 23.2 6.8 16.2 9.8 11.6C11.8 8.4 14.2 5.6 17.8 5.6C21 5.6 22.8 7.6 22.8 10.2C22.8 12 22 13 23.2 15.2C25.2 18.8 25.2 23.2 22.4 26.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  <path class="wing" d="M13.5 14.5C11.2 17.2 11.6 21.2 14.8 23" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>
  <path d="M8.8 26.2H23.2" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>
  <path d="M22.5 8.8L27.4 10.2L22.5 11.7Z" fill="var(--primary)"/>
  <circle cx="19.2" cy="9.3" r="1.25" fill="currentColor"/>
</svg>`;

const PENGY_FOOTER_MARK_SVG = `
<svg width="17" height="17" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <path d="M9.5 26.2C6.5 23.2 6.8 16.2 9.8 11.6C11.8 8.4 14.2 5.6 17.8 5.6C21 5.6 22.8 7.6 22.8 10.2C22.8 12 22 13 23.2 15.2C25.2 18.8 25.2 23.2 22.4 26.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M13.5 14.5C11.2 17.2 11.6 21.2 14.8 23" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
  <path d="M8.8 26.2H23.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
  <path d="M22.5 8.8L27.4 10.2L22.5 11.7Z" fill="var(--primary)"/>
  <circle cx="19.2" cy="9.3" r="1.35" fill="currentColor"/>
</svg>`;

const CHECK_BADGE_SVG = `
<span class="badge ok" aria-hidden="true">
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
    <path class="check-path" d="M3.2 8.4l3 3L12.8 5"/>
  </svg>
</span>`;

const ERROR_BADGE_SVG = `
<span class="badge err" aria-hidden="true">
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
    <path d="M8 4.2v4.6"/>
    <circle cx="8" cy="11.8" r="0.6" fill="currentColor" stroke="none"/>
  </svg>
</span>`;

/** Self-contained HTML page returned by loopback OAuth callbacks. Zero external fetches; matches light and dark OS themes. */
export function renderOAuthPage(title: string, body: string, isOk: boolean): string {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  const safeAppName = escapeHtml(theme.brand.appName);
  const safeShortName = escapeHtml(theme.brand.shortName);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} · ${safeAppName}</title>
<style>
${themeTokensCss}
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: grid;
  place-items: center;
  padding: 24px;
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  background: radial-gradient(520px 320px at 50% 44%, color-mix(in oklch, var(--primary) 9%, transparent), transparent 72%), var(--background);
  color: var(--foreground);
  -webkit-font-smoothing: antialiased;
}
.card {
  width: min(392px, 100%);
  padding: 36px 32px 28px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--card);
  box-shadow: var(--shadow-popover);
  text-align: center;
  animation: card-in 0.32s var(--ease) both;
}
.mark-wrap {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 68px;
  height: 68px;
  margin-bottom: 18px;
  border-radius: 999px;
  background: color-mix(in oklch, var(--primary) 8%, transparent);
  border: 1px solid color-mix(in oklch, var(--primary) 18%, transparent);
}
.pengy { overflow: visible; }
.pengy.hop { animation: mark-hop 0.52s var(--ease) 0.12s both; }
.wing { transform-origin: 13.5px 14.5px; }
.pengy.hop .wing { animation: mark-wing 0.52s var(--ease) 0.12s both; }
.badge {
  position: absolute;
  right: -2px;
  bottom: -2px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  color: var(--on-color);
  border: 2px solid var(--card);
  box-shadow: var(--shadow-card);
}
.badge.ok { background: var(--success); }
.badge.err { background: var(--danger); }
.check-path {
  stroke-dasharray: 18;
  stroke-dashoffset: 18;
  animation: draw-check 0.34s var(--ease) 0.3s forwards;
}
h1 {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.015em;
}
p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted-foreground);
}
.footer {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--foreground);
}
.brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: color-mix(in oklch, var(--primary) 10%, transparent);
}
.brand-name {
  font-family: var(--theme-font-brand, Georgia, "Times New Roman", serif);
  font-size: 14px;
  font-weight: 500;
  letter-spacing: -0.01em;
}
@keyframes card-in {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: none; }
}
@keyframes mark-hop {
  0% { transform: translateY(0) rotate(0deg); }
  30% { transform: translateY(-6px) rotate(-5deg); }
  62% { transform: translateY(0) rotate(3deg); }
  82% { transform: translateY(-2px) rotate(-1.5deg); }
  100% { transform: translateY(0) rotate(0deg); }
}
@keyframes mark-wing {
  0%, 100% { transform: rotate(0deg); }
  35% { transform: rotate(-12deg); }
  70% { transform: rotate(4deg); }
}
@keyframes draw-check {
  to { stroke-dashoffset: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .card, .pengy.hop, .pengy.hop .wing { animation: none !important; }
  .check-path { stroke-dashoffset: 0; animation: none !important; }
}
</style>
</head>
<body>
  <main class="card" role="status">
    <div class="mark-wrap">
      ${isOk ? PENGY_MARK_SVG.replace('class="pengy"', 'class="pengy hop"') : PENGY_MARK_SVG}
      ${isOk ? CHECK_BADGE_SVG : ERROR_BADGE_SVG}
    </div>
    <h1>${safeTitle}</h1>
    <p>${safeBody}</p>
    <div class="footer">
      <div class="brand">
        <span class="brand-mark">${PENGY_FOOTER_MARK_SVG}</span>
        <span class="brand-name">${safeShortName}</span>
      </div>
    </div>
  </main>
</body>
</html>`;
}
