import { parseJson } from './json-file';
import type { TextFile } from './user-files';

/** One feature's settings: a JSON file named for it, read with its defaults beneath and written whole. */
export interface SettingsFile {
  read<Value extends object>(defaults: Value): Value;
  write(value: object): void;
}

export const createSettingsFile = (file: TextFile): SettingsFile => ({
  read: (defaults) => ({ ...defaults, ...parseJson<object>(file.read(), {}) }),
  write: (value) => file.write(JSON.stringify(value, null, 2))
});
