/**
 * Put in the last branch of a switch over a tagged union. If a new variant is added and this switch does not
 * handle it, the build fails here instead of the variant silently taking the default path.
 */
export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
