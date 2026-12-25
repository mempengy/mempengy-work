/** Whether a key name (as an agent writes it) is the Enter key. */
export const isEnter = (key: string): boolean => ['enter', 'return'].includes(key.toLowerCase());
