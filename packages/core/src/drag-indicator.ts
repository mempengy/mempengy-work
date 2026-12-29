import { BrowserWindow, nativeTheme, screen, type Rectangle } from 'electron';
import { isPointOutsideAllRects } from '@mempengy/shared/pane-drag';
import { theme } from '@mempengy/themes/active';

// Generous padding gives soft shadows full room without ever clipping against the window edge.
const SHADOW_PAD = 24;
const PILL_WIN_W = 280 + SHADOW_PAD * 2;
const PILL_WIN_H = 34 + SHADOW_PAD * 2;
const GHOST_WIN_W = 264 + SHADOW_PAD * 2;
const GHOST_WIN_H = 168 + SHADOW_PAD * 2;
const POLL_INTERVAL_MS = 16;

// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let pillWindow: BrowserWindow | null = null;
// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let pollTimer: NodeJS.Timeout | null = null;
// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let lastOutsideState: boolean | null = null;
// oxlint-disable-next-line user-scopes/no-module-state -- Desktop's own windows: there is one user there, and a server makes none.
let activeTitle = '';

/** True when a BrowserWindow is the floating drag indicator. */
export function isDragIndicator(window: BrowserWindow): boolean {
  return pillWindow !== null && !pillWindow.isDestroyed() && window.id === pillWindow.id;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildIndicatorDataUrl(title: string): string {
  const palette = theme.colors.dragIndicator;
  const surface = nativeTheme.shouldUseDarkColors ? palette.dark : palette.light;
  const safeTitle = escapeHtml(title || 'New chat');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
    user-select: none;
  }
  .stage {
    box-sizing: border-box;
    padding: ${SHADOW_PAD}px;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: flex-start;
    justify-content: flex-start;
  }
  /* Inside-app compact chip: mimics native macOS row drag cleanly with unclipped soft shadow */
  .pill {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    max-width: 260px;
    padding: 0 12px;
    border-radius: 9px;
    background: ${surface.pillBg};
    border: 1px solid ${surface.pillBorder};
    color: ${surface.pillFg};
    font-size: 12.5px;
    font-weight: 500;
    letter-spacing: -0.01em;
    box-shadow: ${palette.shadowPill};
    white-space: nowrap;
  }
  .pill-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: ${palette.accent};
    flex-shrink: 0;
  }
  .pill-title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Outside-app Option B: translucent window frame outline ghost */
  .ghost {
    display: none;
    box-sizing: border-box;
    flex-direction: column;
    width: 264px;
    height: 168px;
    border-radius: 12px;
    background: ${surface.ghostBg};
    border: 1.5px solid ${surface.ghostBorder};
    overflow: hidden;
    box-shadow: ${palette.shadowGhost};
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .ghost-bar {
    height: 28px;
    padding: 0 10px;
    border-bottom: 1px solid ${surface.ghostBarBorder};
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .traffic {
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    background: ${surface.dotMuted};
  }
  .ghost-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 12px 16px;
    text-align: center;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 11px;
    border-radius: 7px;
    background: ${palette.accent};
    color: ${palette.onAccent};
    font-size: 12px;
    font-weight: 600;
    letter-spacing: -0.01em;
    box-shadow: ${palette.shadowBadge};
  }
  .ghost-title {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 500;
    color: ${surface.mutedFg};
  }
  body.outside .pill { display: none; }
  body.outside .ghost { display: flex; }
</style>
</head>
<body>
  <div class="stage">
    <div class="pill">
      <span class="pill-dot"></span>
      <span class="pill-title" id="t-pill">${safeTitle}</span>
    </div>
    <div class="ghost">
      <div class="ghost-bar">
        <span class="traffic"></span>
        <span class="traffic"></span>
        <span class="traffic"></span>
      </div>
      <div class="ghost-body">
        <span class="badge"><span>↗</span><span>Open in new window</span></span>
        <span class="ghost-title" id="t-ghost">${safeTitle}</span>
      </div>
    </div>
  </div>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function ensureIndicatorWindow(title: string): BrowserWindow {
  if (pillWindow && !pillWindow.isDestroyed()) {
    return pillWindow;
  }

  pillWindow = new BrowserWindow({
    width: PILL_WIN_W,
    height: PILL_WIN_H,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true
    }
  });
  pillWindow.setAlwaysOnTop(true, 'floating');
  pillWindow.setIgnoreMouseEvents(true, { forward: true });
  void pillWindow.loadURL(buildIndicatorDataUrl(title));
  pillWindow.on('closed', () => {
    pillWindow = null;
    lastOutsideState = null;
  });

  return pillWindow;
}

function syncIndicatorTitle(win: BrowserWindow, title: string) {
  const escaped = JSON.stringify(title || 'New chat');
  void win.webContents
    .executeJavaScript(
      `{
        const pill = document.getElementById('t-pill');
        const ghost = document.getElementById('t-ghost');
        if (pill) { pill.textContent = ${escaped}; }
        if (ghost) { ghost.textContent = ${escaped}; }
      }`
    )
    .catch(() => {});
}

function updateIndicatorPosition(getAppWindowBounds: () => Rectangle[]) {
  const cursor = screen.getCursorScreenPoint();
  const isOutside = isPointOutsideAllRects(cursor, getAppWindowBounds());

  const win = ensureIndicatorWindow(activeTitle);

  if (lastOutsideState !== isOutside) {
    lastOutsideState = isOutside;
    win.setSize(isOutside ? GHOST_WIN_W : PILL_WIN_W, isOutside ? GHOST_WIN_H : PILL_WIN_H, false);
    void win.webContents.executeJavaScript(`document.body.classList.toggle('outside', ${isOutside});`).catch(() => {});
  }

  if (isOutside) {
    // Center the window outline ghost horizontally under the cursor, anchored near its title bar.
    win.setPosition(Math.round(cursor.x - GHOST_WIN_W / 2), Math.round(cursor.y - SHADOW_PAD - 14), false);
  } else {
    // Anchor the compact chip snugly below-right of the pointer with full shadow clearance.
    win.setPosition(Math.round(cursor.x - SHADOW_PAD + 12), Math.round(cursor.y - SHADOW_PAD + 12), false);
  }

  if (!win.isVisible()) {
    win.showInactive();
  }
}

/** Shows the clean floating chip inside app windows and the Option B window outline ghost outside all app windows. */
export function setTearOutCueActive(isActive: boolean, title?: string, getAppWindowBounds: () => Rectangle[] = () => []): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  if (!isActive) {
    lastOutsideState = null;
    if (pillWindow && !pillWindow.isDestroyed() && pillWindow.isVisible()) {
      pillWindow.hide();
    }

    return;
  }

  activeTitle = title ?? activeTitle;
  const win = ensureIndicatorWindow(activeTitle);
  syncIndicatorTitle(win, activeTitle);
  lastOutsideState = null;
  updateIndicatorPosition(getAppWindowBounds);
  pollTimer = setInterval(() => updateIndicatorPosition(getAppWindowBounds), POLL_INTERVAL_MS);
}
