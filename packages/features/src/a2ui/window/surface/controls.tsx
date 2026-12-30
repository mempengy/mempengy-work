import { resolveBinding } from '@mempengy/shared/features/a2ui/common/surface';
import { cn } from '@mempengy/feature-api/renderer';
import { Checkbox } from '@mempengy/ui/components/ui/checkbox';
import { Input } from '@mempengy/ui/components/ui/input';
import { Select } from '@mempengy/ui/components/ui/select';
import { Switch } from '@mempengy/ui/components/ui/switch';
import { Textarea } from '@mempengy/ui/components/ui/textarea';

import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { asStr, asNum, asBool, bindingPath, isRecord, type NodeContext } from './context';

function buttonClass(variant: string): string {
  switch (variant) {
    case 'primary':
    case 'default':
      return 'bg-primary text-primary-foreground hover:bg-primary/90 border-transparent';
    case 'danger':
      return 'bg-danger text-on-color hover:bg-danger/90 border-transparent';
    case 'ghost':
      return 'bg-transparent hover:bg-accent text-foreground border-transparent';
    default:
      return 'bg-background hover:bg-accent text-foreground border-border';
  }
}

export function renderButton({ component, props, surfaceData, trigger }: NodeContext) {
  const label = asStr(resolveBinding(props.label ?? props.text, surfaceData), a2uiCopy.visual.button);
  const variant = asStr(props.variant, 'default');
  const cls = buttonClass(variant);

  return (
    <button
      key={component.id}
      type="button"
      disabled={Boolean(props.disabled)}
      onClick={() => trigger(component)}
      className={cn(
        'inline-flex h-8 cursor-pointer items-center justify-center rounded-md border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        cls
      )}
    >
      {label}
    </button>
  );
}

export function renderTextField({ component, props, surfaceData, updateValue }: NodeContext) {
  const label = asStr(props.label);
  const path = bindingPath(props.value);
  const text = asStr(resolveBinding(props.value, surfaceData));

  return (
    <label key={component.id} className="flex min-w-[160px] flex-1 flex-col gap-1">
      {label && <span className="text-xs font-medium text-foreground">{label}</span>}
      <Input
        type={asStr(props.inputType, 'text') as 'text'}
        value={text}
        placeholder={asStr(props.placeholder)}
        readOnly={!path}
        onChange={(e) => updateValue(path, (e.target as HTMLInputElement).value)}
        className="h-8 bg-background px-2.5 text-xs"
      />
    </label>
  );
}

export function renderTextArea({ component, props, surfaceData, updateValue }: NodeContext) {
  const label = asStr(props.label);
  const path = bindingPath(props.value);
  const text = asStr(resolveBinding(props.value, surfaceData));

  return (
    <label key={component.id} className="flex w-full flex-col gap-1">
      {label && <span className="text-xs font-medium text-foreground">{label}</span>}
      <Textarea
        rows={Math.max(2, asNum(props.rows, 3))}
        value={text}
        placeholder={asStr(props.placeholder)}
        readOnly={!path}
        onChange={(e) => updateValue(path, (e.target as HTMLTextAreaElement).value)}
        className="bg-background px-2.5 py-1.5 text-xs"
      />
    </label>
  );
}

export function renderSelect({ component, props, surfaceData, updateValue }: NodeContext) {
  const label = asStr(props.label);
  const path = bindingPath(props.value);
  const text = asStr(resolveBinding(props.value, surfaceData));
  const opts = Array.isArray(props.options) ? props.options : [];

  return (
    <label key={component.id} className="flex min-w-[160px] flex-1 flex-col gap-1">
      {label && <span className="text-xs font-medium text-foreground">{label}</span>}
      <Select value={text} onChange={(e) => updateValue(path, (e.target as HTMLSelectElement).value)} className="h-8 bg-background px-2 text-xs">
        {opts.map((option: unknown, i: number) => {
          const ov = isRecord(option) ? asStr(option.value ?? option.label) : asStr(option);
          const ol = isRecord(option) ? asStr(option.label ?? option.value) : asStr(option);

          return (
            <option key={`${ov}_${i}`} value={ov}>
              {ol}
            </option>
          );
        })}
      </Select>
    </label>
  );
}

export function renderCheckbox({ component, props, surfaceData, updateValue }: NodeContext) {
  const label = asStr(props.label ?? props.text);
  const path = bindingPath(props.checked ?? props.value);
  const checked = asBool(resolveBinding(props.checked ?? props.value, surfaceData));

  return (
    <label key={component.id} className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
      <Checkbox checked={checked} onChange={(e) => updateValue(path, (e.target as HTMLInputElement).checked)} />
      <span>{label}</span>
    </label>
  );
}

export function renderSwitch({ component, props, surfaceData, updateValue }: NodeContext) {
  const label = asStr(props.label ?? props.text);
  const path = bindingPath(props.checked ?? props.value);
  const checked = asBool(resolveBinding(props.checked ?? props.value, surfaceData));

  return (
    <label key={component.id} className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-foreground">
      <Switch on={checked} onChange={(isChecked) => updateValue(path, isChecked)} label={label} />
      <span>{label}</span>
    </label>
  );
}
