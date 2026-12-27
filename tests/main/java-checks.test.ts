import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findJdk, javaHomeFor, requiredJava } from '@mempengy/core/checks/java';
import { detectChecks } from '@mempengy/core/checks/detect';
import { withCheckEnv } from '@mempengy/core/checks/run';
import { withJavaTmp } from '@mempengy/core/sandbox/java-tmp';
import { blockedHintMessage } from '@mempengy/core/agent/tools/shell-tools';

const project = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'jdk-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }

  return dir;
};

const jdks = () => {
  const root = mkdtempSync(join(tmpdir(), 'jdks-'));
  const make = (name: string) => {
    mkdirSync(join(root, name, 'bin'), { recursive: true });
    writeFileSync(join(root, name, 'bin', 'java'), '');

    return join(root, name);
  };

  return { dirs: [make('17.0.0-tem'), make('17.0.10-tem'), make('21.0.4-tem'), make('openjdk-26.0.1')], make };
};

test('the Java version a project asks for comes from the files that say it', () => {
  assert.equal(requiredJava(project({ '.sdkmanrc': 'java=17.0.10-tem\n' })), 17);
  assert.equal(requiredJava(project({ '.java-version': '21\n' })), 21);
  assert.equal(requiredJava(project({ '.tool-versions': 'nodejs 20\njava temurin-21.0.2+13\n' })), 21);
  assert.equal(requiredJava(project({ 'pom.xml': '<properties><java.version>17</java.version></properties>' })), 17);
  assert.equal(
    requiredJava(project({ 'pom.xml': '<properties><maven.compiler.release>21</maven.compiler.release><java.version>8</java.version></properties>' })),
    21
  );
  assert.equal(requiredJava(project({ 'pom.xml': '<maven.compiler.source>1.8</maven.compiler.source>' })), 8);
  assert.equal(requiredJava(project({ 'build.gradle.kts': 'kotlin { jvmToolchain(17) }' })), 17);
  assert.equal(requiredJava(project({ 'build.gradle': "sourceCompatibility = '11'" })), 11);
  assert.equal(requiredJava(project({ '.gitlab-ci.yml': 'build:\n  image: maven:3.9-eclipse-temurin-17\n' })), 17);
  assert.equal(requiredJava(project({ 'package.json': '{}' })), null);
});

test('the newest installed JDK of that version is chosen', () => {
  const { dirs } = jdks();
  assert.match(findJdk(17, dirs) ?? '', /17\.0\.10-tem$/);
  assert.match(findJdk(21, dirs) ?? '', /21\.0\.4-tem$/);
  assert.match(findJdk(26, dirs) ?? '', /openjdk-26/);
  assert.equal(findJdk(11, dirs), null);
  assert.equal(javaHomeFor(project({ '.sdkmanrc': 'java=11.0.1-tem' }), dirs), null);
});

test("a Java check runs on the project's JDK, and a user setting wins", () => {
  const { dirs } = jdks();
  const cwd = project({ 'pom.xml': '<java.version>17</java.version>' });
  const run = withCheckEnv({ name: 'test', command: 'mvn -B -o -q test' }, javaHomeFor(cwd, dirs));
  assert.match(run.command, /^export JAVA_HOME='[^']*17\.0\.10-tem'\nexport PATH=".*\/17\.0\.10-tem\/bin:\$PATH"\nmvn -B -o -q test$/);
  assert.match(run.note, /JDK 17/);
  // Not a JVM command, or the user chose: nothing added.
  assert.equal(withCheckEnv({ name: 'test', command: 'npm test' }, javaHomeFor(cwd, dirs)).command, 'npm test');
  const own = withCheckEnv({ name: 'test', command: 'mvn test', env: { JAVA_HOME: '/my/jdk' } }, javaHomeFor(cwd, dirs));
  assert.equal(own.command, "export JAVA_HOME='/my/jdk'\nmvn test");
  assert.equal(own.note, '');
});

test('.pengy/checks.json can set env for all checks or one', () => {
  const cwd = project({
    '.pengy/checks.json': JSON.stringify({
      env: { A: '1', 'bad name': 'x' },
      checks: [
        { name: 'one', command: 'make a' },
        { name: 'two', command: 'make b', env: { A: '2', B: 'q' } }
      ]
    })
  });
  const checks = detectChecks(cwd);
  assert.deepEqual(
    checks.map((check) => [check.name, check.env]),
    [
      ['one', { A: '1' }],
      ['two', { A: '2', B: 'q' }]
    ]
  );
  assert.equal(withCheckEnv(checks[1], null).command, "export A='2'\nexport B='q'\nmake b");
});

test('a JVM started in the sandbox gets the sandbox temp folder, other commands do not', () => {
  const env = withJavaTmp('mvn -B test', { TMPDIR: '/t' }, '/t');
  assert.equal(env.JAVA_TOOL_OPTIONS, '-Djava.io.tmpdir=/t');
  assert.equal(withJavaTmp('cd x && ./gradlew test', {}, '/t').JAVA_TOOL_OPTIONS, '-Djava.io.tmpdir=/t');
  assert.equal(withJavaTmp('java -jar a.jar', { JAVA_TOOL_OPTIONS: '-Xmx1g' }, '/t').JAVA_TOOL_OPTIONS, '-Djava.io.tmpdir=/t -Xmx1g');
  assert.equal(withJavaTmp('npm test', {}, '/t').JAVA_TOOL_OPTIONS, undefined);
  assert.equal(withJavaTmp('echo javascript', {}, '/t').JAVA_TOOL_OPTIONS, undefined);
});

test('the "blocked by sandbox" hint is softened when the output holds recognized failures', () => {
  assert.match(blockedHintMessage('filesystem'), /Blocked by sandbox/);
  const soft = blockedHintMessage('filesystem', true);
  assert.doesNotMatch(soft, /Blocked by sandbox/);
  assert.match(soft, /unsandboxed: true only then/);
  assert.match(blockedHintMessage('network', true), /network access is disabled/);
});
