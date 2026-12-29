/** One field of what a promise gives, or nothing where it gives nothing. */
export async function fieldOf<Value, Key extends keyof Value>(value: Promise<Value | null | undefined>, key: Key): Promise<Value[Key] | undefined> {
  const found = await value;

  return found?.[key];
}
