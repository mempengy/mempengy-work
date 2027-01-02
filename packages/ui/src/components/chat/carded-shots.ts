import { createContext } from 'react';

/** The ids of the tool blocks whose screenshot a "Last view" card shows, so the step does not show it a second time. */
export const CardedShots = createContext<ReadonlySet<number>>(new Set());
