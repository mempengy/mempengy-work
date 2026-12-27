import type { ComponentChildren } from 'preact';
import type { Dispatch, StateUpdater } from 'preact/hooks';
import type { A2UIComponent } from '@mempengy/shared/features/a2ui/common/surface';

/** What one node is drawn from: the component itself and the surface's live state. */
export interface NodeContext {
  component: A2UIComponent;
  props: Record<string, unknown>;
  children: ComponentChildren[];
  depth: number;
  surfaceData: Record<string, unknown>;
  tabState: Record<string, number>;
  setTabState: Dispatch<StateUpdater<Record<string, number>>>;
  updateValue: (path: string | null, nextVal: unknown) => void;
  trigger: (component: A2UIComponent) => void;
  renderNode: (id: string, depth: number) => ComponentChildren;
}

export const asStr = (value: unknown, fallback = ''): string => (value === null || value === undefined ? fallback : String(value));
export const asNum = (value: unknown, fallback = 0): number => {
  const parsedNumber = Number(value);

  return Number.isFinite(parsedNumber) ? parsedNumber : fallback;
};

export const asBool = (value: unknown): boolean => Boolean(value);
export const bindingPath = (value: unknown): string | null => (typeof value === 'string' && value.startsWith('@') && value.length > 1 ? value : null);

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
