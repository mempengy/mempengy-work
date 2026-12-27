/** Hides keys, tokens and passwords in an address, a command line or an error before the model reads it. */

const SECRET_NAME = 'key|token|secret|password|passwd|auth|credential|signature|bearer';

const PATTERNS: [RegExp, string][] = [
  [/(\/\/)[^/\s"'@]+@/g, '$1…@'], // user:password@host
  [new RegExp(`([?&][^=&\\s]*(?:${SECRET_NAME}|sig)[^=&\\s]*=)[^&\\s"']+`, 'gi'), '$1…'], // ?api_key=…
  [new RegExp(`((?:^|\\s)--?[\\w-]*(?:${SECRET_NAME})[\\w-]*(?:=|\\s+))(?!…)[^\\s-][^\\s]*`, 'gi'), '$1…'], // --token …
  [new RegExp(`((?:^|\\s)[A-Za-z_]*(?:${SECRET_NAME})[A-Za-z_]*=)(?!…)\\S+`, 'gi'), '$1…'], // API_KEY=…
  [/\b(Bearer\s+)(?!…)[\w.~+/=-]{8,}/g, '$1…']
];

/** Plugins may put a variable from the user's environment into an address or a command, so those values are hidden too. */
function environmentSecrets(): string[] {
  const named = new RegExp(SECRET_NAME, 'i');
  const environment = typeof process === 'undefined' ? {} : process.env;

  return Object.entries(environment).flatMap(([name, value]) => (named.test(name) && value && value.length >= 8 ? [value] : []));
}

export function maskSecrets(text: string): string {
  const withoutValues = environmentSecrets().reduce((masked, value) => masked.split(value).join('…'), text);

  return PATTERNS.reduce((masked, [pattern, replacement]) => masked.replace(pattern, replacement), withoutValues);
}
