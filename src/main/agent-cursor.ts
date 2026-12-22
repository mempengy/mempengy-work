import { theme } from '../themes/active';

/**
 * The agent's cursor, used by both browser use and computer use: an arrow that glides to each target, a ripple where it presses,
 * and a label saying what is being done.
 */
const { accent, label, onLabel, shadow, labelShadow } = theme.colors.cursor;

export const AGENT_CURSOR_COLOR = accent;

/** How long the cursor takes to get to a new point. */
export const CURSOR_MOVE_MS = 200;

/** How long the cursor takes to glide from where a drag presses to where it lets go. */
export const CURSOR_DRAG_MS = 600;

/**
 * The source of `createCursor(canvas)`, to run wherever the cursor is drawn: our own overlay window, or inside a web page. It
 * returns `move(width, height, x, y, label, isClick, isWaited)`, `glide(x, y, durationMs)`, `carry(dx, dy)`, `label(text)`, `hide()` and
 * `mask(width, height, visible, holes)`.
 */
export const CURSOR_PAINTER = `function createCursor(cv) {
const ctx = cv.getContext('2d')
const COLOR = ${JSON.stringify(accent)}
let W = 0, H = 0, visible = true, holes = []
let shown = false, text = '', x = 0, y = 0, sx = 0, sy = 0, tx = 0, ty = 0
let moveStart = 0, moveDur = ${CURSOR_MOVE_MS}, ringStart = 0, ringDur = 500, ringX = 0, ringY = 0, raf = 0

function resize(w, h) {
  const dpr = window.devicePixelRatio || 1
  if (W === w && H === h && cv.width === Math.round(w * dpr) && cv.height === Math.round(h * dpr)) return
  W = w; H = h
  cv.width = Math.round(w * dpr)
  cv.height = Math.round(h * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function easeOut(t) { return 1 - Math.pow(1 - t, 3) }

function draw(now) {
  raf = 0
  ctx.clearRect(0, 0, W, H)
  if (!shown || !visible) return
  let more = false
  if (moveStart) {
    const p = Math.min(1, (now - moveStart) / moveDur)
    const e = easeOut(p)
    x = sx + (tx - sx) * e
    y = sy + (ty - sy) * e
    if (p < 1) more = true
    else moveStart = 0
  }
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  if (ringStart && now >= ringStart) {
    const rp = (now - ringStart) / ringDur
    if (rp < 1) {
      const e = easeOut(rp)
      const r = 14 * (0.4 + 1.4 * e)
      ctx.save()
      ctx.globalAlpha = 0.9 * (1 - e)
      ctx.strokeStyle = COLOR
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(ringX, ringY, r, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
      more = true
    } else {
      ringStart = 0
    }
  } else if (ringStart) {
    more = true
  }
  // Arrow pointer
  ctx.save()
  ctx.translate(x, y)
  ctx.shadowColor = '${shadow}'
  ctx.shadowBlur = 2
  ctx.shadowOffsetY = 1
  ctx.beginPath()
  ctx.moveTo(3, 2); ctx.lineTo(10.5, 21); ctx.lineTo(13.1, 13.1); ctx.lineTo(21, 10.5); ctx.closePath()
  ctx.fillStyle = COLOR
  ctx.fill()
  ctx.lineWidth = 1.5
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '${onLabel}'
  ctx.stroke()
  ctx.restore()
  // Label pill
  if (text) {
    ctx.save()
    ctx.font = '600 13px -apple-system,system-ui,sans-serif'
    let txt = text
    const maxW = 222
    if (ctx.measureText(txt).width > maxW) {
      while (txt.length > 1 && ctx.measureText(txt + '…').width > maxW) txt = txt.slice(0, -1)
      txt += '…'
    }
    const tw = ctx.measureText(txt).width
    const px = x + 18, py = y + 24, pw = tw + 18, ph = 26
    ctx.shadowColor = '${labelShadow}'
    ctx.shadowBlur = 8
    ctx.shadowOffsetY = 2
    ctx.fillStyle = '${label}'
    ctx.beginPath()
    ctx.roundRect(px, py, pw, ph, 8)
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '${onLabel}'
    ctx.textBaseline = 'middle'
    ctx.fillText(txt, px + 9, py + ph / 2)
    ctx.restore()
  }
  // Punch out foreground window occluders directly from the canvas alpha buffer.
  if (holes.length) {
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = '#000'
    for (const r of holes) {
      const rad = Math.min(10, Math.floor(Math.min(r.w, r.h) / 2))
      ctx.beginPath()
      ctx.roundRect(r.x, r.y, r.w, r.h, rad)
      ctx.fill()
    }
  }
  ctx.restore()
  if (more) raf = requestAnimationFrame(draw)
}

function schedule() { if (!raf) raf = requestAnimationFrame(draw) }

return {
  mask(w, h, vis, rects) {
    resize(w, h)
    visible = vis
    holes = rects
    schedule()
  },
  hide() {
    shown = false
    moveStart = 0
    ringStart = 0
    schedule()
  },
  label(next) {
    text = next
    schedule()
  },
  move(w, h, nx, ny, next, isClick, isWaited) {
    resize(w, h)
    text = next
    if (!shown) { sx = x = nx; sy = y = ny } else { sx = x; sy = y }
    tx = nx; ty = ny
    shown = true
    moveDur = ${CURSOR_MOVE_MS}
    const now = performance.now()
    moveStart = now
    ringX = nx; ringY = ny
    ringStart = isClick ? now + moveDur : 0
    schedule()
    return isWaited ? new Promise((done) => setTimeout(done, moveDur)) : undefined
  },
  glide(nx, ny, durationMs) {
    sx = x; sy = y
    tx = nx; ty = ny
    moveDur = durationMs
    moveStart = performance.now()
    schedule()
  },
  carry(dx, dy) {
    x += dx; y += dy
    sx += dx; sy += dy
    tx += dx; ty += dy
    ringX += dx; ringY += dy
    schedule()
  }
}
}`;
