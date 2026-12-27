/** "1 chat", "2 chats". For catalog entries that count something. */
export const plural = (count: number, one: string, many = `${one}s`): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;
