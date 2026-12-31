import { UNLIMITED_BUDGET } from '@mempengy/shared/features/huddle/common/hats';
import { DEFAULT_HUDDLE_SETTINGS, MIN_BUDGET_TOKENS, SETTING_RANGES, type HuddleSettings } from '@mempengy/shared/features/huddle/common/settings';
import { Changed, type SettingsFile } from '@mempengy/feature-api/main';

const isWholeNumberWithin = (value: unknown, { min, max }: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const isBudget = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && (value >= MIN_BUDGET_TOKENS || value === UNLIMITED_BUDGET);

const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';

/** Whether a value may be kept for each setting. */
const IS_VALID: { [Name in keyof HuddleSettings]: (value: unknown) => boolean } = {
  isEnabled: isFlag,
  budget: isBudget,
  canHatch: isFlag,
  hatchLimit: (value) => isWholeNumberWithin(value, SETTING_RANGES.hatchLimit),
  threadLimit: (value) => isWholeNumberWithin(value, SETTING_RANGES.threadLimit),
  depthLimit: (value) => isWholeNumberWithin(value, SETTING_RANGES.depthLimit)
};

/** The fields of a patch (or of the file) that may be kept; a budget is rounded. */
function validFields(fields: Partial<Record<keyof HuddleSettings, unknown>>): Partial<HuddleSettings> {
  const kept: Record<string, unknown> = {};
  for (const name of Object.keys(IS_VALID) as (keyof HuddleSettings)[]) {
    const value = fields[name];
    if (IS_VALID[name](value)) {
      kept[name] = name === 'budget' ? Math.round(value as number) : value;
    }
  }

  return kept as Partial<HuddleSettings>;
}

/** The huddle's settings, in the huddle's own file. A field of the file that is missing or out of range reads as its default. A change takes effect at once: every reader asks when it uses a value. */
export class HuddleSettingsStore {
  /** Said when a change decides which tools an agent is built with, so agents already built are dropped. */
  readonly toolsChanged = new Changed();
  private current: HuddleSettings;
  private readonly stopWatching: () => void;

  constructor(private file: SettingsFile) {
    this.current = { ...DEFAULT_HUDDLE_SETTINGS, ...validFields(file.read<object>({})) };
    this.stopWatching = file.onChange?.(() => this.reload()) ?? (() => undefined);
  }

  get(): HuddleSettings {
    return this.current;
  }

  /** Re-reads the settings file after an external update, telling agents to rebuild if the tool set changed. */
  reload(): void {
    const before = this.current;
    this.current = { ...DEFAULT_HUDDLE_SETTINGS, ...validFields(this.file.read<object>({})) };
    if (before.isEnabled !== this.current.isEnabled || before.canHatch !== this.current.canHatch) {
      this.toolsChanged.emit();
    }
  }

  dispose(): void {
    this.stopWatching();
  }

  /** Keeps each field of the patch that is valid, and returns all of them. */
  update(patch: Partial<Record<keyof HuddleSettings, unknown>>): HuddleSettings {
    const before = this.current;
    this.current = { ...before, ...validFields(patch) };
    this.file.write(this.current);
    if (before.isEnabled !== this.current.isEnabled || before.canHatch !== this.current.canHatch) {
      this.toolsChanged.emit();
    }

    return this.current;
  }
}
