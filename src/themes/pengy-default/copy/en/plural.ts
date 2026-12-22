/** "1 chat", "2 chats". For catalog entries that count something. */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
