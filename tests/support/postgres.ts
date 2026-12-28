/**
 * The URL of a database of its own for one test file, next to the shared test database: files run side by side, and each one clears the
 * database it uses. Named `rls_<name>`, made beside `rls_test` and owned by the same role (see .github/workflows/check.yml).
 */
export function databaseFor(name: string): string | undefined {
  const base = process.env.PENGY_TEST_POSTGRES;
  if (!base) {
    return undefined;
  }

  const url = new URL(base);
  url.pathname = `/rls_${name}`;

  return url.toString();
}
