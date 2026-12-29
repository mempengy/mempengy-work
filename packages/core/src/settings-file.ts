import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from './json-file';

/** One feature's settings: a JSON file named for it, read with its defaults beneath and written whole. */
export interface SettingsFile {
  read<Value extends object>(defaults: Value): Value;
  write(value: object): void;
}

export function createSettingsFile(dir: string, id: string): SettingsFile {
  const file = join(dir, `${id}.json`);

  return {
    read: (defaults) => ({ ...defaults, ...readJson<object>(file, {}) }),
    write: (value) => {
      mkdirSync(dir, { recursive: true });
      writeJson(file, value, { pretty: true });
    }
  };
}
