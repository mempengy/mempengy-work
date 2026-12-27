import type { AgentEvent } from '@mempengy/shared/events';

export const words = (text: string): AgentEvent[] => text.split(/(?<= )/).map((word) => ({ type: 'token', ns: [], text: word }));

export const stream = (text: string): [number, AgentEvent][] => words(text).map((word, i) => [i === 0 ? 400 : 35, word]);
