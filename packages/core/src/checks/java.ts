import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const read = (root: string, file: string): string | null => {
  try {
    return readFileSync(join(root, file), 'utf8');
  } catch {
    return null;
  }
};

/** "17", "17.0.10-tem", "temurin-17.0.10+7" and "1.8.0_392" all mean a Java version; 1.x is the old numbering. */
function majorOf(text: string): number | null {
  const match = /(?:^|[^\d.])(\d+)(?:\.(\d+))?/.exec(text);
  if (!match) {
    return null;
  }

  const leading = Number(match[1]);
  const major = leading === 1 && match[2] ? Number(match[2]) : leading;

  return major >= 6 && major <= 99 ? major : null;
}

/** The Java version a project says it needs, from the files that usually say it. Null when none does. */
export function requiredJava(root: string): number | null {
  const first = (text: string | null, re: RegExp) => {
    const match = text ? re.exec(text) : null;

    return match ? majorOf(match[1]) : null;
  };

  const pom = read(root, 'pom.xml');
  const gradle = read(root, 'build.gradle') ?? read(root, 'build.gradle.kts');

  return (
    first(read(root, '.sdkmanrc'), /^\s*java\s*=\s*(\S+)/m) ??
    first(read(root, '.java-version'), /^\s*(\S+)/) ??
    first(read(root, '.tool-versions'), /^\s*java\s+(\S+)/m) ??
    first(pom, /<maven\.compiler\.release>\s*([\d.]+)\s*</) ??
    first(pom, /<java\.version>\s*([\d.]+)\s*</) ??
    first(pom, /<release>\s*([\d.]+)\s*</) ??
    first(pom, /<maven\.compiler\.source>\s*([\d.]+)\s*</) ??
    first(gradle, /jvmToolchain\(\s*(\d+)\s*\)/) ??
    first(gradle, /JavaLanguageVersion\.of\(\s*(\d+)\s*\)/) ??
    first(gradle, /JavaVersion\.VERSION_(\d+)/) ??
    first(gradle, /sourceCompatibility\s*=?\s*['"]?([\d.]+)/) ??
    first(read(root, '.gitlab-ci.yml'), /image:\s*['"]?[\w./:-]*?(?:temurin|jdk|openjdk|corretto|java)[-_:]?(\d{2})\b/i)
  );
}

/** Where JDKs usually live, each entry being a JAVA_HOME. */
export function jdkDirs(home = homedir()): string[] {
  const out: string[] = [];
  const list = (dir: string, suffix = '') => {
    try {
      for (const name of readdirSync(dir)) {
        if (name !== 'current') {
          out.push(join(dir, name, suffix));
        }
      }
    } catch {
      // not installed here
    }
  };

  list(join(home, '.sdkman', 'candidates', 'java'));
  list('/Library/Java/JavaVirtualMachines', 'Contents/Home');
  list(join(home, 'Library', 'Java', 'JavaVirtualMachines'), 'Contents/Home');
  list('/usr/lib/jvm');

  return out;
}

/** The newest installed JDK of that major version. `dirs` is for tests. */
export function findJdk(major: number, dirs: string[] = jdkDirs()): string | null {
  const nameOf = (dir: string) =>
    dir
      .replace(/\/Contents\/Home$/, '')
      .split('/')
      .pop() ?? '';
  const matches = dirs.filter((directory) => existsSync(join(directory, 'bin', 'java')) && majorOf(nameOf(directory)) === major);

  return matches.sort((left, right) => nameOf(right).localeCompare(nameOf(left), undefined, { numeric: true }))[0] ?? null;
}

/** JAVA_HOME for the JDK a project asks for, when one is installed. */
export function javaHomeFor(root: string, dirs?: string[]): { home: string; major: number } | null {
  const major = requiredJava(root);
  const home = major ? findJdk(major, dirs) : null;

  return major && home ? { home, major } : null;
}
