/** Working the page: the mouse and keyboard as DevTools sends them, and the few things done to an element directly. */
import { INTERACTIVE, type AccessibilityNode } from './tree';

export type Send = <Result = unknown>(method: string, params?: object) => Promise<Result>;

export interface Point {
  x: number;
  y: number;
}

export type Modifier = 'alt' | 'ctrl' | 'cmd' | 'shift';

const MODIFIER_BITS: Record<Modifier, number> = { alt: 1, ctrl: 2, cmd: 4, shift: 8 };

/** The named keys: what the page sees as `key`, its virtual key code, and the text it types. */
const KEYS: Record<string, [key: string, code: number, text?: string]> = {
  enter: ['Enter', 13, '\r'],
  return: ['Enter', 13, '\r'],
  tab: ['Tab', 9],
  escape: ['Escape', 27],
  backspace: ['Backspace', 8],
  delete: ['Delete', 46],
  space: [' ', 32, ' '],
  up: ['ArrowUp', 38],
  down: ['ArrowDown', 40],
  left: ['ArrowLeft', 37],
  right: ['ArrowRight', 39],
  pageup: ['PageUp', 33],
  pagedown: ['PageDown', 34],
  home: ['Home', 36],
  end: ['End', 35]
};

export const isEnter = (key: string) => ['enter', 'return'].includes(key.toLowerCase());

export async function pressKey(send: Send, key: string, modifiers: Modifier[] = []): Promise<void> {
  const named = KEYS[key.toLowerCase().replace(/^arrow/, '')];
  if (!named && key.length !== 1) {
    throw new Error(`Unknown key ${key}. Use one character, or ${Object.keys(KEYS).join(', ')}.`);
  }

  const [name, code, text] = named ?? [key, key.toUpperCase().charCodeAt(0), key];
  const bits = modifiers.reduce((sum, modifier) => sum | MODIFIER_BITS[modifier], 0);
  const typed = text && !modifiers.some((modifier) => modifier !== 'shift') ? { text } : {};
  const event = { key: name, windowsVirtualKeyCode: code, modifiers: bits };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...typed });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

export async function clickAt(send: Send, { x, y }: Point): Promise<void> {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/** Scrolls an element into view and gives its middle, in the page’s viewport. */
export async function centreOf(send: Send, backendNodeId: number): Promise<Point> {
  await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
  const { model } = await send<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId });
  const quad = model.content;

  return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 };
}

/** Runs `source` with the element as `this`, and `other` as its argument. */
export async function callOn<Result>(send: Send, backendNodeId: number, source: string, other?: number | string): Promise<Result> {
  const resolve = async (node: number) => {
    const { object } = await send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: node });

    return object.objectId;
  };

  const argument = typeof other === 'number' ? { objectId: await resolve(other) } : { value: other };
  const { result, exceptionDetails } = await send<{ result: { value: Result }; exceptionDetails?: { exception?: { description?: string } } }>(
    'Runtime.callFunctionOn',
    { objectId: await resolve(backendNodeId), functionDeclaration: source, arguments: [argument], returnByValue: true }
  );
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? 'The page refused that.');
  }

  return result.value;
}

/** Null when a click on the element would reach it, else what is in the way. */
const COVERING = `function (hit) {
  const target = this.nodeType === 3 ? this.parentNode : this
  for (let node = hit; node; node = node.parentNode || node.host) {
    if (node === target || node.control === target) return null
  }
  const element = hit.nodeType === 3 ? hit.parentNode : hit
  return (element.getAttribute('aria-label') || element.innerText || element.tagName).trim().slice(0, 60)
}`;

async function nodeAt(send: Send, { x, y }: Point): Promise<number | undefined> {
  const found = await send<{ backendNodeId?: number }>('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y) }).catch(() => undefined);

  return found?.backendNodeId;
}

/** A click that lands on something else would look like it worked, so it is refused. */
export async function checkUncovered(send: Send, backendNodeId: number, point: Point): Promise<void> {
  const hit = await nodeAt(send, point);
  const covering = hit && hit !== backendNodeId ? await callOn<string | null>(send, backendNodeId, COVERING, hit) : null;
  if (covering !== null) {
    throw new Error(`Something covers that element: "${covering}". Deal with it first.`);
  }
}

/** The name of what is at a point, preferring the control it is part of. */
export async function nameAt(send: Send, point: Point): Promise<string> {
  const backendNodeId = await nodeAt(send, point);
  if (!backendNodeId) {
    return '';
  }

  const { nodes } = await send<{ nodes: AccessibilityNode[] }>('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: true });
  const named = nodes.filter((node) => String(node.name?.value ?? '').trim());
  const control = named.find((node) => INTERACTIVE.has(node.role?.value as string));

  return String((control ?? named[0])?.name?.value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Puts `text` in place of whatever the field holds, or after it when appending. */
export async function fillField(send: Send, backendNodeId: number, text: string, append: boolean): Promise<void> {
  await send('DOM.focus', { backendNodeId });
  if (!append) {
    await callOn(
      send,
      backendNodeId,
      `function () {
        if (this.select) this.select()
        else if (this.isContentEditable) getSelection().selectAllChildren(this)
      }`
    );
    if (!text) {
      return pressKey(send, 'backspace');
    }
  }

  await send('Input.insertText', { text });
}

export async function chooseOption(send: Send, backendNodeId: number, wanted: string): Promise<void> {
  const problem = await callOn<string>(
    send,
    backendNodeId,
    `function (wanted) {
      const select = this.closest ? this.closest('select') : null
      if (!select) return 'That is not a dropdown list. Click it, then click the choice.'
      const options = [...select.options]
      const option = options.find((each) => each.label.trim() === wanted || each.value === wanted)
      if (!option) return 'No such choice. There are: ' + options.map((each) => each.label.trim()).slice(0, 40).join(', ')
      select.value = option.value
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return ''
    }`,
    wanted
  );
  if (problem) {
    throw new Error(problem);
  }
}

/** The label of the button that Enter in this field would press, or nothing. */
export const SUBMIT_LABEL = `function () {
  const field = this && this.closest ? this : document.activeElement
  const form = field && (field.form || field.closest('form'))
  const button = form && form.querySelector('button:not([type=button]):not([type=reset]), input[type=submit], input[type=image]')
  return button ? (button.innerText || button.value || button.getAttribute('aria-label') || '') : ''
}`;
