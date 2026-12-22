import { theme } from '../themes/active';

/**
 * Shared appearance of the agent cursor used by both browser use and computer use:
 * arrow pointer, click/action ripple ring, and floating action label.
 */
const { accent, label, onLabel, shadow, labelShadow } = theme.colors.cursor;

export const AGENT_CURSOR_COLOR = accent;

export const AGENT_CURSOR_SVG = `<svg width="24" height="24" viewBox="0 0 24 24" style="position:absolute;left:0;top:0;display:block;filter:drop-shadow(0 1px 2px ${shadow})"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="${AGENT_CURSOR_COLOR}" stroke="${onLabel}" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

export const AGENT_CURSOR_RING_STYLE = `position:absolute;left:-14px;top:-14px;width:28px;height:28px;border:2px solid ${AGENT_CURSOR_COLOR};border-radius:50%;box-sizing:border-box;opacity:0;pointer-events:none`;

export const AGENT_CURSOR_LABEL_STYLE = `position:absolute;left:18px;top:24px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:${label};color:${onLabel};font:600 13px/1.2 -apple-system,system-ui,sans-serif;padding:5px 9px;border-radius:8px;box-shadow:0 2px 8px ${labelShadow};pointer-events:none`;

export const AGENT_CURSOR_TRANSITION = 'transform .35s cubic-bezier(.2,.8,.2,1),opacity .25s';

export const AGENT_CURSOR_INNER_HTML = `<div data-role="ring" style="${AGENT_CURSOR_RING_STYLE}"></div>${AGENT_CURSOR_SVG}<div data-role="label" style="${AGENT_CURSOR_LABEL_STYLE}"></div>`;

export const AGENT_CURSOR_RING_KEYFRAMES = [
  { opacity: 0.9, transform: 'scale(.4)' },
  { opacity: 0, transform: 'scale(1.8)' }
];
