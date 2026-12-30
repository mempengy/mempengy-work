import { signal } from '@preact/signals-react';

/** The last frame streamed of what each chat's agent worked in, so it stays in the chat after the stream stops. Gone on reload. */
export const lastFrames = signal<Record<string, string>>({});

export const frameKey = (threadId: string, target: string | number) => `${threadId}\0${target}`;
