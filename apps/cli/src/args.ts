/** Pure CLI argument parser and validator for headless mempengy runs. */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import { HELPER_ROLES, type HelperModels } from '@mempengy/shared/ipc/settings';

export type OutputFormat = 'text' | 'json' | 'jsonl';
export type SandboxChoice = 'off' | 'on';

export interface ParsedCliArgs {
  kind: 'run' | 'help' | 'version';
  workspace?: string;
  model?: string;
  prompt?: string;
  promptFile?: string;
  outDir?: string;
  mode: ThreadMode;
  permission: PermissionMode;
  sandbox: SandboxChoice;
  network: boolean;
  timeoutSec?: number;
  /** 0 means unlimited (default). */
  runBudget: number;
  profile: string;
  helperModels: Partial<HelperModels>;
  format: OutputFormat;
  isQuiet: boolean;
  isVerbose: boolean;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export const CLI_HELP = `Usage:
  mempengy [run] [options]
  mempengy [folder]                Open a folder in the desktop app (macOS wrapper)

Options:
  -C, --workspace <dir>            Workspace directory (default: current directory)
  -m, --model <provider:model>     Model ref (or set MEMPENGY_MODEL)
  -p, --prompt <text>              Inline prompt text
      --prompt-file <path>         Read prompt from file ('-' for stdin)
  -o, --out <dir>                  Write events.jsonl, response.md, and result.json
      --mode <code|work>           Agent mode (default: code)
      --permission <auto|edits|ask>
                                   Permission mode (default: auto)
      --sandbox <off|on>           OS command sandbox (default: off)
      --network                    Allow network in sandboxed commands
      --timeout <seconds>          Wall-clock timeout in seconds
      --run-budget <tokens>        Optional token ceiling (default: 0, unlimited)
      --profile <id>               Model profile override (default: auto)
      --explore <provider:model>   Helper model for explore sub-agent
      --research <provider:model>  Helper model for research sub-agent
      --quick <provider:model>     Helper model for quick tasks
      --build <provider:model>     Helper model for builder sub-agent
      --format <text|json|jsonl>   Stdout output format (default: text)
      --quiet                      Suppress stderr progress output
      --verbose                    Print detailed stderr progress output
  -h, --help                       Show this help message
  -v, --version                    Show version
`;

const SHORT_FLAGS: Record<string, string> = {
  '-C': '--workspace',
  '-m': '--model',
  '-p': '--prompt',
  '-o': '--out',
  '-h': '--help',
  '-v': '--version'
};

function takeValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const value = argv[index + 1];
  if (value === undefined) {
    throw new CliUsageError(`Missing value for ${flag}.`);
  }

  return { value, nextIndex: index + 1 };
}

function parseNonNegativeNumber(raw: string, flag: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new CliUsageError(`Invalid value "${raw}" for ${flag}: expected a non-negative number.`);
  }

  return parsed;
}

function parsePositiveNumber(raw: string, flag: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new CliUsageError(`Invalid value "${raw}" for ${flag}: expected a positive number.`);
  }

  return parsed;
}

function parseChoice<T extends string>(raw: string, allowed: readonly T[], flag: string): T {
  if (!allowed.includes(raw as T)) {
    throw new CliUsageError(`Invalid value "${raw}" for ${flag}: expected ${allowed.join(' | ')}.`);
  }

  return raw as T;
}

function normalizeFlag(token: string): { flag: string; inlineValue?: string } {
  const eqIndex = token.indexOf('=');
  if (eqIndex !== -1) {
    const rawFlag = token.slice(0, eqIndex);
    const expanded = SHORT_FLAGS[rawFlag] ?? rawFlag;

    return { flag: expanded, inlineValue: token.slice(eqIndex + 1) };
  }

  return { flag: SHORT_FLAGS[token] ?? token };
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ParsedCliArgs {
  const args = argv[0] === 'run' ? argv.slice(1) : argv;
  const parsed: ParsedCliArgs = {
    kind: 'run',
    model: env.MEMPENGY_MODEL || undefined,
    mode: 'code',
    permission: 'auto',
    sandbox: 'off',
    network: false,
    runBudget: 0,
    profile: 'auto',
    helperModels: {},
    format: 'text',
    isQuiet: false,
    isVerbose: false
  };

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('-') || token === '-') {
      throw new CliUsageError(`Unexpected argument "${token}". Use --help for usage.`);
    }

    const { flag, inlineValue } = normalizeFlag(token);
    const nextValue = () => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }

      const taken = takeValue(args, i, flag);
      i = taken.nextIndex;

      return taken.value;
    };

    switch (flag) {
      case '--help':
        return { ...parsed, kind: 'help' };
      case '--version':
        return { ...parsed, kind: 'version' };
      case '--workspace':
        parsed.workspace = nextValue();
        break;
      case '--model':
        parsed.model = nextValue();
        break;
      case '--prompt':
        parsed.prompt = nextValue();
        break;
      case '--prompt-file':
        parsed.promptFile = nextValue();
        break;
      case '--out':
        parsed.outDir = nextValue();
        break;
      case '--mode':
        parsed.mode = parseChoice(nextValue(), ['code', 'work'], flag);
        break;
      case '--permission':
        parsed.permission = parseChoice(nextValue(), ['auto', 'edits', 'ask'], flag);
        break;
      case '--sandbox':
        parsed.sandbox = parseChoice(nextValue(), ['off', 'on'], flag);
        break;
      case '--network':
        parsed.network = true;
        break;
      case '--timeout':
        parsed.timeoutSec = parsePositiveNumber(nextValue(), flag);
        break;
      case '--run-budget':
        parsed.runBudget = Math.floor(parseNonNegativeNumber(nextValue(), flag));
        break;
      case '--profile':
        parsed.profile = nextValue();
        break;
      case '--format':
        parsed.format = parseChoice(nextValue(), ['text', 'json', 'jsonl'], flag);
        break;
      case '--quiet':
        parsed.isQuiet = true;
        break;
      case '--verbose':
        parsed.isVerbose = true;
        break;
      case '--explore':
      case '--research':
      case '--quick':
      case '--build': {
        const role = flag.slice(2);
        if (role === 'build') {
          (parsed.helperModels as Record<string, string>).build = nextValue();
        } else if ((HELPER_ROLES as readonly string[]).includes(role)) {
          parsed.helperModels[role as (typeof HELPER_ROLES)[number]] = nextValue();
        }

        break;
      }

      default:
        throw new CliUsageError(`Unknown option "${flag}". Use --help for usage.`);
    }
  }

  if (parsed.prompt !== undefined && parsed.promptFile !== undefined) {
    throw new CliUsageError('Pass either --prompt or --prompt-file, not both.');
  }

  if (parsed.isQuiet && parsed.isVerbose) {
    throw new CliUsageError('Pass either --quiet or --verbose, not both.');
  }

  return parsed;
}

export function resolveWorkspace(rawWorkspace: string | undefined, cwd: string = process.cwd()): string {
  const candidate = rawWorkspace ? resolve(cwd, rawWorkspace) : cwd;
  if (!existsSync(candidate)) {
    throw new CliUsageError(`Workspace does not exist: ${candidate}`);
  }

  const real = realpathSync.native(candidate);
  if (!statSync(real).isDirectory()) {
    throw new CliUsageError(`Workspace is not a directory: ${candidate}`);
  }

  return real;
}

export function resolvePrompt(parsed: ParsedCliArgs, readStdin?: () => string): string {
  if (parsed.prompt !== undefined) {
    if (!parsed.prompt.trim()) {
      throw new CliUsageError('Prompt cannot be empty.');
    }

    return parsed.prompt;
  }

  if (parsed.promptFile !== undefined) {
    if (parsed.promptFile === '-') {
      const text = (readStdin ?? (() => readFileSync(0, 'utf8')))();
      if (!text.trim()) {
        throw new CliUsageError('Prompt read from stdin is empty.');
      }

      return text;
    }

    const filePath = resolve(parsed.promptFile);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      throw new CliUsageError(`Prompt file not found: ${filePath}`);
    }

    const text = readFileSync(filePath, 'utf8');
    if (!text.trim()) {
      throw new CliUsageError(`Prompt file is empty: ${filePath}`);
    }

    return text;
  }

  if (readStdin) {
    const text = readStdin();
    if (text.trim()) {
      return text;
    }
  } else if (!process.stdin.isTTY) {
    const text = readFileSync(0, 'utf8');
    if (text.trim()) {
      return text;
    }
  }

  throw new CliUsageError('Provide a prompt via --prompt, --prompt-file, or piped stdin.');
}
