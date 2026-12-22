/** Programs that start a JVM, directly or through a build tool. */
export const JVM_COMMAND = /(^|[\s;&|(])(\.\/)?(java|javac|jar|jshell|mvn|mvnw|gradle|gradlew|sbt|ant|kotlinc?|scala)(\s|$)/;

/**
 * On macOS a JVM takes its temp folder from the system, not from TMPDIR, so inside the sandbox it tries the user's real temp folder,
 * which is read-only there. Maven's test runner then fails with "Unable to create temporary directory", and every `mvn` prints a
 * "Operation not permitted" line. This points the JVM at the sandbox's own temp folder, only for commands that start one (the setting
 * makes every JVM print a "Picked up JAVA_TOOL_OPTIONS" line).
 */
export function withJavaTmp(command: string, env: Record<string, string>, tmpDir: string): Record<string, string> {
  if (!JVM_COMMAND.test(command)) {
    return env;
  }

  const ours = `-Djava.io.tmpdir=${tmpDir}`;

  return { ...env, JAVA_TOOL_OPTIONS: [ours, env.JAVA_TOOL_OPTIONS].filter(Boolean).join(' ') };
}
