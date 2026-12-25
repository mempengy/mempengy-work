/**
 * The page as lines of text with refs. A ref stays with its element while the page lasts and is never given to another, so one
 * from an earlier look either finds the same element or nothing.
 */

export const INTERACTIVE = new Set([
  'link',
  'button',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'option',
  'slider',
  'spinbutton'
]);
const STRUCTURE = new Set(['heading', 'img', 'listitem', 'row', 'cell', 'columnheader', 'article', 'navigation', 'main', 'dialog', 'alertdialog']);
const DIALOG = new Set(['dialog', 'alertdialog']);

/** A page can be huge; the model gets a bounded amount, and is told it was cut. */
const MAX_TEXT = 23000;

/** The parts of a DevTools accessibility node the snapshot reads. */
export interface AccessibilityNode {
  nodeId: string;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  ignored?: boolean;
  backendDOMNodeId?: number;
  childIds?: string[];
}

export interface Item {
  ref: string;
  role: string;
  name: string;
}

export interface PageRead {
  text: string;
  dialogs: number;
}

export const clip = (body: string, max = MAX_TEXT) => (body.length > max ? `${body.slice(0, max)}\n… (cut: ${body.length - max} more characters)` : body);

/** Whether a node is worth a line: something to act on, a named landmark, or text that does not just repeat its control. */
function isShown(node: AccessibilityNode, parentRole?: string): boolean {
  if (node.ignored || !node.backendDOMNodeId) {
    return false;
  }

  const role = node.role?.value as string;
  const name = (node.name?.value as string) ?? '';
  if (INTERACTIVE.has(role) || (STRUCTURE.has(role) && name)) {
    return true;
  }

  return role === 'StaticText' && !!name.trim() && !INTERACTIVE.has(parentRole ?? '') && parentRole !== 'heading';
}

export class PageTree {
  private refByNode = new Map<number, string>();
  private nodes = new Map<string, number>(); // ref -> backendDOMNodeId, for the latest read
  private items: Item[] = [];
  private count = 0;

  /** The page was replaced, so its elements are gone. */
  forget(): void {
    this.refByNode.clear();
    this.nodes.clear();
    this.items = [];
  }

  nodeOf(ref: string): number {
    const node = this.nodes.get(ref);
    if (!node) {
      throw new Error(`Unknown ref ${ref}: it is not on the page as last read. Take a new snapshot.`);
    }

    return node;
  }

  nameOf(ref: string): string {
    return this.items.find((item) => item.ref === ref)?.name ?? '';
  }

  /** The one element with that label (and role, if given). */
  find(role: string | undefined, label: string | undefined): Item {
    const ofRole = role ? this.items.filter((item) => item.role.toLowerCase() === role.toLowerCase()) : this.items.filter((item) => item.role !== 'text');
    const wanted = label?.trim().toLowerCase();
    const exact = wanted ? ofRole.filter((item) => item.name.toLowerCase() === wanted) : ofRole;
    const found = exact.length || !wanted ? exact : ofRole.filter((item) => item.name.toLowerCase().includes(wanted));
    if (found.length !== 1) {
      const what = `${role ?? 'element'} "${label ?? ''}"`;
      throw new Error(found.length ? `${found.length} elements match ${what}; name one by its ref.` : `No ${what} on the page.`);
    }

    return found[0];
  }

  read(nodes: AccessibilityNode[]): PageRead {
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const lines: string[] = [];
    let dialogs = 0;
    this.nodes.clear();
    this.items = [];
    const walk = (id: string, depth: number, parentRole?: string) => {
      const node = byId.get(id);
      if (!node) {
        return;
      }

      const role = node.role?.value as string;
      dialogs += !node.ignored && DIALOG.has(role) ? 1 : 0;
      const shown = isShown(node, parentRole);
      if (shown) {
        lines.push(this.describe(node, depth));
      }

      for (const childId of node.childIds ?? []) {
        walk(childId, shown ? depth + 1 : depth, shown ? role : parentRole);
      }
    };

    if (nodes[0]) {
      walk(nodes[0].nodeId, 0);
    }

    return { text: clip(lines.join('\n')), dialogs };
  }

  /** The node’s line, giving it a ref if it is new. */
  private describe(node: AccessibilityNode, depth: number): string {
    const role = node.role?.value === 'StaticText' ? 'text' : (node.role?.value as string);
    const name = (node.name?.value as string) ?? '';
    const backendNodeId = node.backendDOMNodeId!;
    const ref = this.refByNode.get(backendNodeId) ?? `ref_${++this.count}`;
    this.refByNode.set(backendNodeId, ref);
    this.nodes.set(ref, backendNodeId);
    this.items.push({ ref, role, name: name.replace(/\s+/g, ' ').trim() });
    const value = node.value?.value ? ` value=${JSON.stringify(node.value.value)}` : '';

    return `${'  '.repeat(depth)}[${ref}] ${role}${name ? ` ${JSON.stringify(name.slice(0, 120))}` : ''}${value}`;
  }
}
