/** Telling when a step says yes to a dialog that is about losing something, though its button may only say OK. */
import { isEnter } from '@mempengy/shared/feature-api/shared';
import { insideOf, namesOf } from './plan-targets';
import type { SingleStep } from './plan-steps';
import type { Item, Node } from './results';

const RISK =
  /\b(delet(e|es|ed|ing)|eras(e|es|ed|ing)|permanently|irreversible|overwrit(e|es|ing|ten)|discard(s|ed|ing)?|unsaved|lose|lost|undone|payment|purchase|already exists|want to (remove|replace|send|submit|publish|buy|pay))\b/i;

/** Buttons that leave things as they are. “Don’t Save” is not one: it loses the work. */
const BACKS_OUT = /^(cancel|no|not now|close|back|go back|keep\b.*|don[’']?t (?!save).*)$/i;

/** What someone wrote, or a list of files, may hold any word without the dialog being about it. */
const CONTENT = new Set(['Table', 'Outline', 'List', 'Browser', 'TextArea', 'TextField', 'SearchField', 'ComboBox']);

const isBackingOut = (node: Node) => node.role === 'Button' && namesOf(node).some((name) => BACKS_OUT.test(name));

/** The positions of the nodes a dialog holds: those of the sheet around the target, else of the whole window. */
function dialogAround(nodes: Node[], target: Node | undefined): number[] {
  const sheets = nodes.flatMap((node, i) => (node.role === 'Sheet' ? [insideOf(nodes, i)] : []));
  const around = target ? sheets.filter((inside) => inside.some((i) => nodes[i] === target)) : sheets;

  return around.at(-1) ?? nodes.map((_, i) => i);
}

/** What a dialog says by itself. */
function messageOf(nodes: Node[], inside: number[]): string {
  const content = new Set(inside.flatMap((i) => (CONTENT.has(nodes[i].role) ? insideOf(nodes, i) : [])));

  return inside
    .filter((i) => nodes[i].role === 'StaticText' && !content.has(i))
    .map((i) => `${nodes[i].words} ${nodes[i].value ?? ''}`)
    .join('\n');
}

/**
 * Whether a step agrees to a dialog that warns of a loss: a click on any of its buttons but one that backs out, or a key that
 * presses one. A window counts as a dialog when it offers a way back, such as Cancel, since the driver does not say.
 */
export function isAgreeingToRisk(step: SingleStep, item: Item | undefined, nodes: Node[]): boolean {
  const target = item && nodes.find((node) => node.item === item);
  const isPress = step.action === 'click' && target?.role === 'Button' && !isBackingOut(target);
  const isKey = step.action === 'key' && (isEnter(step.key!) || /^space$/i.test(step.key!));
  if (!isPress && !isKey) {
    return false;
  }

  const inside = dialogAround(nodes, target);

  return inside.some((i) => isBackingOut(nodes[i])) && RISK.test(messageOf(nodes, inside));
}
