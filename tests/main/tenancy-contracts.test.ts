import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import type { ContractRouting } from '@mempengy/shared/contrib';

const FEATURES = join(import.meta.dirname, '../../packages/shared/src/features');
/** A parameter that holds a chat's id, by its name. A review thread or a note's thread is not one: those are named for what they are. */
const CHAT_PARAMETER = /^(\w*thread\w*|\w*chat\w*)\??:/i;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);

    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }

    return name.endsWith('.ts') ? [path] : [];
  });
}

function parametersOf(text: string, from: number): string[] {
  let depth = 0;
  let end = from;
  for (; end < text.length; end += 1) {
    if (text[end] === '(') {
      depth += 1;
    } else if (text[end] === ')') {
      depth -= 1;
    }

    if (depth === 0) {
      break;
    }
  }

  const parameters: string[] = [];
  let nesting = 0;
  let current = '';
  for (const character of text.slice(from + 1, end)) {
    if ('({[<'.includes(character)) {
      nesting += 1;
    } else if (')}]'.includes(character)) {
      nesting -= 1;
    }

    if (character === ',' && nesting === 0) {
      parameters.push(current.trim());
      current = '';
    } else {
      current += character;
    }
  }

  return [...parameters, current.trim()];
}

/** Every method of a feature's `...Api` interface that takes a chat's id, with the positions it takes it at. */
function chatMethodsIn(file: string): { method: string; positions: number[] }[] {
  const found: { method: string; positions: number[] }[] = [];
  const text = readFileSync(file, 'utf8');
  for (const block of text.matchAll(/interface (\w+Api)\b[^{]*\{([\s\S]*?)\n\}/g)) {
    const body = block[2];
    for (const member of body.matchAll(/^ {2}(\w+)\??\s*[:(]/gm)) {
      const open = body.indexOf('(', member.index);
      if (open < 0) {
        continue;
      }

      const positions = parametersOf(body, open).flatMap((parameter, index) => (CHAT_PARAMETER.test(parameter) ? [index] : []));
      if (positions.length) {
        found.push({ method: member[1], positions });
      }
    }
  }

  return found;
}

test('every method of a feature that takes a chat id says so in its contract, so the host can check it', async () => {
  let checked = 0;
  for (const file of sourceFiles(FEATURES)) {
    const methods = chatMethodsIn(file);
    if (!methods.length) {
      continue;
    }

    const exported = (await import(file)) as Record<string, unknown>;
    const contracts = Object.entries(exported).filter(([name]) => name.endsWith('Contract')) as [string, ContractRouting][];
    assert.equal(contracts.length, 1, `${relative(FEATURES, file)} has chat methods and must export one contract`);
    for (const { method, positions } of methods) {
      checked += 1;
      assert.deepEqual(contracts[0][1].chats?.[method], positions, `${contracts[0][1].id}.${method}: list chat argument ${positions} under \`chats\``);
    }
  }

  assert.ok(checked >= 20, 'the scan found the methods');
});
