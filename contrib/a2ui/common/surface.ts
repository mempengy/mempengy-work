// Shared schema, validator, and link syntax for declarative A2UI artifacts (`kind: 'a2ui'`)
// and inline ```a2ui fenced blocks inside doc artifacts / chat messages.
// Inspired by Google's A2UI protocol (flat component list + data model + @path bindings).

import { jsonrepair } from 'jsonrepair';
import { errorMessage } from '../../../src/shared/errors';
import { isRecord } from '../../../src/shared/guards';

export type A2UIComponentType =
  | 'Column'
  | 'Row'
  | 'Grid'
  | 'Card'
  | 'Heading'
  | 'Text'
  | 'Badge'
  | 'Divider'
  | 'Spacer'
  | 'Button'
  | 'TextField'
  | 'TextArea'
  | 'Select'
  | 'Checkbox'
  | 'Switch'
  | 'Tabs'
  | 'List'
  | 'Table'
  | 'Stat'
  | 'Progress'
  | 'Alert'
  | 'Image'
  | 'Avatar';

export const A2UI_COMPONENT_TYPES: readonly A2UIComponentType[] = [
  'Column',
  'Row',
  'Grid',
  'Card',
  'Heading',
  'Text',
  'Badge',
  'Divider',
  'Spacer',
  'Button',
  'TextField',
  'TextArea',
  'Select',
  'Checkbox',
  'Switch',
  'Tabs',
  'List',
  'Table',
  'Stat',
  'Progress',
  'Alert',
  'Image',
  'Avatar'
] as const;

export interface A2UIComponent {
  id: string;
  type: A2UIComponentType;
  /** Child component ids (for Column, Row, Grid, Card, Tabs). */
  children?: string[];
  /** Arbitrary validated props for the component (text, label, variant, placeholder, options, columns, rows, value, etc.). */
  props?: Record<string, unknown>;
  /** Optional action name emitted when interacted with (Button click, etc.). */
  action?: string;
}

export interface A2UISurface {
  /** Optional heading shown as the card title when the surface is framed (chat card, previews). */
  title?: string;
  root: string;
  components: A2UIComponent[];
  // oxlint-disable-next-line id-denylist -- key of the persisted A2UI format
  data?: Record<string, unknown>;
}

const TYPE_SET = new Set<string>(A2UI_COMPONENT_TYPES);

/** Matches a standalone `[[a2ui:123]]` or `[[a2ui:123|Title]]` marker, tolerating markdown-escaped brackets. */
export const A2UI_LINK = /^\\?\[\\?\[a2ui:\s*(\d+)(?:\s*\\?\|\s*([^\]\\]*?))?\s*\\?\]\\?\]$/;

export const a2uiLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[a2ui:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[a2ui:${id}]]`);

export function parseA2UILink(text: string): { id: number; title: string } | null {
  const match = text.trim().match(A2UI_LINK);
  if (!match) {
    return null;
  }

  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id, title: (match[2] ?? '').trim() };
}

/** One component, normalized. `seen` collects the ids so far, to refuse a repeat. */
function validateComponent(component: A2UIComponent, i: number, seen: Set<string>): A2UIComponent {
  const id = String(component?.id ?? '').trim();
  if (!id) {
    throw new Error(`Component at index ${i} is missing an id.`);
  }

  if (seen.has(id)) {
    throw new Error(`Duplicate component id "${id}".`);
  }

  seen.add(id);
  const type = String(component?.type ?? '').trim();
  if (!TYPE_SET.has(type)) {
    throw new Error(`Component "${id}" has unsupported type "${type}". Allowed: ${A2UI_COMPONENT_TYPES.join(', ')}.`);
  }

  const out: A2UIComponent = { id, type: type as A2UIComponentType };
  if (Array.isArray(component.children)) {
    out.children = component.children.map((ch) => String(ch ?? '').trim()).filter(Boolean);
  }

  if (isRecord(component.props)) {
    out.props = { ...component.props };
  }

  if (typeof component.action === 'string' && component.action.trim()) {
    out.action = component.action.trim();
  }

  return out;
}

/** Validate and normalize an A2UI surface payload. Throws a clear message the model can act on. */
export function validateA2UI(raw: A2UISurface): A2UISurface {
  if (!raw || typeof raw !== 'object') {
    throw new Error('A2UI payload must be an object.');
  }

  if (!Array.isArray(raw.components) || !raw.components.length) {
    throw new Error('A2UI surface must have a non-empty components array.');
  }

  const seen = new Set<string>();
  const components: A2UIComponent[] = raw.components.map((component, i) => validateComponent(component, i, seen));
  for (const component of components) {
    const unknownChild = component.children?.find((child) => !seen.has(child));
    if (unknownChild !== undefined) {
      throw new Error(`Component "${component.id}" references unknown child "${unknownChild}".`);
    }
  }

  const root = String(raw.root ?? '').trim() || components[0].id;
  if (!seen.has(root)) {
    throw new Error(`Root component "${root}" does not exist in components.`);
  }

  const out: A2UISurface = { root, components };
  if (typeof raw.title === 'string' && raw.title.trim()) {
    out.title = raw.title.trim();
  }

  if (isRecord(raw.data)) {
    // oxlint-disable-next-line id-denylist -- key of the persisted A2UI format
    out.data = raw.data;
  }

  return out;
}

export function parseA2UI(json: string): A2UISurface {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    // Models emitting fenced blocks make predictable JSON mistakes; repair once before giving up.
    try {
      parsed = JSON.parse(jsonrepair(json));
    } catch {
      throw new Error(`Invalid A2UI JSON: ${errorMessage(e)}`);
    }
  }

  return validateA2UI(parsed as A2UISurface);
}

export const serializeA2UI = (surface: A2UISurface): string => JSON.stringify(validateA2UI(surface), null, 2);

/** Resolve a dotted path like `user.name` or `/user/name` against the surface data model. */
export function getAtPath(model: Record<string, unknown>, path: string): unknown {
  const clean = path.replace(/^[@/]+/, '');
  if (!clean) {
    return undefined;
  }

  const parts = clean.split(/[./]/).filter(Boolean);
  let current: unknown = model;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }

    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

/** Return a shallow-cloned data model with the value set at a dotted or slash path. */
export function setAtPath(model: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path
    .replace(/^[@/]+/, '')
    .split(/[./]/)
    .filter(Boolean);
  if (!parts.length) {
    return model;
  }

  const root: Record<string, unknown> = { ...model };
  let current = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const segment = parts[i];
    const next = current[segment];
    const child: Record<string, unknown> = next && typeof next === 'object' && !Array.isArray(next) ? { ...next } : {};
    current[segment] = child;
    current = child;
  }

  current[parts[parts.length - 1]] = value;

  return root;
}

/** Resolve a prop value that may be a literal or an `@path` binding into the data model. */
export function resolveBinding(value: unknown, model: Record<string, unknown>): unknown {
  if (typeof value === 'string' && value.startsWith('@') && value.length > 1) {
    return getAtPath(model, value);
  }

  return value;
}
