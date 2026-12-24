import { Sparkles } from 'lucide-preact';
import { providerLabel, settings } from '@/state';
import type { Block } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Separator } from '../ui/separator';
import { useEnter } from './enter';
import { copy } from '../../../../themes/active';
import { modelLabel, parseModelRef } from '../../../../shared/model-ref';

export function modelName(ref: string) {
  const { provider } = parseModelRef(ref);
  const title = modelLabel(settings.value?.models ?? [], ref);

  return provider ? `${providerLabel(provider)} · ${title}` : title;
}

export function ModelChange({ b }: { b: Extract<Block, { kind: 'model_change' }> }) {
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <Separator class="flex-1" />
      <span class="flex items-center gap-1.5 text-center">
        <Sparkles size={12} class="shrink-0" />
        <span>
          {copy.chat.model.changedFrom}
          <span class="font-medium text-foreground">{modelName(b.from)}</span>
          {copy.chat.model.changedTo}
          <span class="font-medium text-foreground">{modelName(b.to)}</span>
        </span>
      </span>
      <Separator class="flex-1" />
    </div>
  );
}

/** Said once in a chat: the builder's model could not be created, so it runs on the Design model. */
export function BuildFallback({ b }: { b: Extract<Block, { kind: 'build_fallback' }> }) {
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <Separator class="flex-1" />
      <span class="flex items-center gap-1.5 text-center">
        <Sparkles size={12} class="shrink-0" />
        <span>{copy.chat.model.buildUnavailable(modelName(b.model), modelName(b.fallback))}</span>
      </span>
      <Separator class="flex-1" />
    </div>
  );
}
