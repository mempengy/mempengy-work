import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyCommand } from '@mempengy/core/agent/read-only-shell';

const ok = (text: string) => assert.equal(readOnlyCommand(text).ok, true, text);
const no = (command: string, why?: RegExp) => {
  const result = readOnlyCommand(command);
  assert.equal(result.ok, false, command);
  if (why && !result.ok) {
    assert.match(result.reason, why, command);
  }
};

test('plain reads, alone or chained, are read-only', () => {
  ok('ls -a');
  ok('ls -a; echo ---; git status --porcelain | head -30');
  ok('cat src/a.java && wc -l src/a.java');
  ok('git -C . log --oneline -3');
  ok('git diff --stat HEAD~1');
  ok('grep -rn "minSup" src | head');
  ok('rg -n "a;b" src');
  ok('find . -name "*.java" | sort | head');
  ok('ls missing 2>/dev/null || echo none');
  ok('mvn -v 2>&1 | head -3');
  ok('java -version 2>&1');
  ok('cd src && ls');
  ok('echo "a > b"');
  ok('ls\ncat x');
});

test('anything that can write or run something else is not', () => {
  no('rm -rf target', /not one of/);
  no('cat a > b', /redirect/);
  no('echo hi >> notes.md', /redirect/);
  no('ls | tee out.txt', /not one of/);
  no('sed -i s/a/b/ f', /not one of/);
  no('ls `pwd`', /substitution/);
  no('ls $(pwd)', /substitution/);
  no('ls & rm x', /background/);
  no('sleep 1 &', /background/);
  no('FOO=1 ls', /variable/);
  no('./script.sh', /path to a program/);
  no('/bin/ls', /path to a program/);
  no('find . -name x -exec rm {} ;', /find -exec/);
  no('find . -delete', /find -delete/);
  no('sort -o out in', /sort -o/);
  no('rg --pre cat x', /--pre/);
  no('git commit -m x', /not a read/);
  no('git push', /not a read/);
  no('git -c core.pager=x log', /not a read/);
  no('git diff --output=out.patch', /can write/);
  no('mvn test', /not one of/);
  no('', /redirect/);
});

test('a refusal names the dedicated tool', () => {
  const result = readOnlyCommand('git commit -m x');
  assert.ok(!result.ok && /git_status/.test(result.use ?? ''));
  const pipedResult = readOnlyCommand('cat a | tee b');
  assert.ok(!pipedResult.ok);
});
