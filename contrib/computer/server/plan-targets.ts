/** Finding what a step of a plan is aimed at in the window as it was last read. */
import type { SingleStep } from './plan-steps';
import type { Item, Node } from './results';
import type { Shown } from './views';

/** The names an element goes by: what is quoted or bracketed in its words, or the words themselves. */
export function namesOf({ words }: Pick<Node, 'words'>): string[] {
  const named = [...words.matchAll(/"([^"]*)"|\(([^()]*)\)/g)].map((found) => found[1] ?? found[2]);

  return (named.length ? named : [words]).map((name) => name.trim().toLowerCase());
}

const sameRole = (node: Node, role: string) => node.role.toLowerCase() === role.toLowerCase().replace(/^ax/, '');

/** A node and everything inside it, as positions in the list. */
export function insideOf(nodes: Node[], start: number): number[] {
  let end = start + 1;
  while (end < nodes.length && nodes[end].indent > nodes[start].indent) {
    end++;
  }

  return Array.from({ length: end - start }, (_, i) => start + i);
}

const ROWS = new Set(['Row', 'Cell', 'ListItem']);

/** Whether everything in this node belongs together. A group does only when it holds no smaller groups, or it might be the whole list. */
function isRow(nodes: Node[], position: number): boolean {
  const { role } = nodes[position];

  return (
    ROWS.has(role) || (role === 'Group' && !insideOf(nodes, position).some((i) => i !== position && (nodes[i].role === 'Group' || ROWS.has(nodes[i].role))))
  );
}

/** The nodes in the same row as some text. */
function nearText(found: Node[], nodes: Node[], near: string): Node[] {
  const wanted = near.trim().toLowerCase();
  const says = (node: Node) => namesOf(node).includes(wanted) || node.value?.trim().toLowerCase() === wanted;
  const rows = nodes.flatMap((_, i) => (isRow(nodes, i) ? [insideOf(nodes, i).map((position) => nodes[position])] : []));

  return found.filter((node) => rows.some((row) => row.includes(node) && row.some(says)));
}

function findByLabel(nodes: Node[], { role, label, near, action }: SingleStep, isPartial: boolean): Node {
  // Text that cannot be acted on can still be read.
  const usable = action === 'read' ? nodes : nodes.filter((node) => node.item);
  const ofRole = role ? usable.filter((node) => sameRole(node, role)) : usable;
  const wanted = label?.trim().toLowerCase();
  const exact = wanted ? ofRole.filter((node) => namesOf(node).includes(wanted)) : ofRole;
  const named = exact.length || !wanted ? exact : ofRole.filter((node) => node.words.toLowerCase().includes(wanted));
  const found = near ? nearText(named, nodes, near) : named;
  if (found.length !== 1) {
    const what = `${role ?? 'element'} "${label ?? ''}"${near ? ` in a row with "${near}"` : ''}`;
    const missing = isPartial ? `No ${what} in the part of the window that could be listed.` : `No ${what} in the window.`;
    throw new Error(found.length ? `${found.length} elements match ${what}; name one by its id${near ? '' : ', or say what it is near'}.` : missing);
  }

  return found[0];
}

/**
 * The element an id stands for in the latest read. One that was filled in may have lost its id with its name; for anything but a
 * click its place among its role will do.
 */
function findById(id: string, { before, now, isClick }: { before: Item[]; now: Item[]; isClick: boolean }): Item {
  const same = now.find((item) => item.id === id);
  if (same) {
    return same;
  }

  const old = before.find((item) => item.id === id);
  if (!old) {
    throw new Error(`Element ${id} is not from the latest view of this window.`);
  }

  const ofRole = (items: Item[]) => items.filter((item) => item.role === old.role);
  const placed = !isClick && ofRole(now).length === ofRole(before).length ? ofRole(now)[ofRole(before).indexOf(old)] : undefined;
  if (!placed) {
    throw new Error(`Element ${id} changed or went away.`);
  }

  return placed;
}

/** What a step is aimed at, or nothing for one that goes to whatever has the focus. */
export function targetOf(step: SingleStep, view: Shown | undefined, before: Item[]): Node | undefined {
  const nodes = view?.nodes ?? [];
  if (step.element) {
    const item = findById(step.element, { before, now: view?.items ?? [], isClick: step.action === 'click' });

    return nodes.find((node) => node.item === item);
  }

  return step.label || step.role ? findByLabel(nodes, step, !!view?.isPartial) : undefined;
}

/** What a node holds: its own value, else the text inside it, else its name. */
export function contentOf(node: Node, view: Shown): string {
  if (node.value !== undefined) {
    return node.value;
  }

  const inside = insideOf(view.nodes, view.nodes.indexOf(node)).flatMap((i) => view.nodes[i].value ?? []);

  return inside.length ? inside.join('\n') : node.words.trim().replace(/^["(](.*)[")]$/, '$1');
}

/** Elements that only hold others, so the one a point is meant for is inside them. */
const CONTAINERS = new Set(['Window', 'Group', 'ScrollArea', 'SplitGroup', 'LayoutArea', 'Toolbar', 'TabGroup', 'WebArea']);

export const TEXT_FIELDS = new Set(['TextField', 'TextArea', 'SearchField', 'ComboBox']);
/** What does the same wherever in it the click lands. */
const CONTROLS = new Set([...TEXT_FIELDS, 'Button', 'CheckBox', 'RadioButton', 'PopUpButton', 'MenuButton', 'DisclosureTriangle', 'Link']);

/**
 * The element under a point of the latest screenshot. A plan clicks that instead of the point, so it is checked like any other
 * and found again if the window changes. Throws when it is not certain what the click would hit.
 */
export function elementAt({ x, y }: { x: number; y: number }, view: Shown | undefined): Item {
  const refuse = (why: string) => new Error(`${why} at ${x}, ${y}, so none of the steps was done. Use computer_click for that point on its own.`);
  if (!view?.scale) {
    throw refuse('No screenshot says what is');
  }

  // A sheet lies over controls that are still listed, and the list does not say which is on top.
  if (view.sheets) {
    throw refuse('A dialog is open, so it is not certain what is');
  }

  const point = { x: x / view.scale, y: y / view.scale };
  const area = (item: Item) => view.boxes.get(item.token)!.w * view.boxes.get(item.token)!.h;
  const hit = view.items
    .filter((item) => {
      const box = view.boxes.get(item.token);

      return !!box && !CONTAINERS.has(item.role) && point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
    })
    .sort((first, second) => area(first) - area(second))[0];
  if (!hit || !CONTROLS.has(hit.role)) {
    throw refuse('There is no known control');
  }

  if (!hit.words && !TEXT_FIELDS.has(hit.role)) {
    throw refuse(`There is a ${hit.role} with no name`);
  }

  return hit;
}
