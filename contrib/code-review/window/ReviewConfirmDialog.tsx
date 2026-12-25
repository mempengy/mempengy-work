import { Check, X } from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { cn, ModelSelect, openPlugins, pluginSection } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { LoadedReview } from '../common/types';
import { copy } from '../copy';
import { availableSkills, loadReviewSkills, reviewConfig, updateReviewPreferences } from './state';

export interface ReviewConfirmDialogProps {
  open: boolean;
  review: LoadedReview;
  onClose: () => void;
  onConfirm: (options: { modelRef: string | null; skillIds: string[]; instructions: string }) => void;
}

export function ReviewConfirmDialog({ open, review, onClose, onConfirm }: ReviewConfirmDialogProps) {
  const config = reviewConfig.value;
  const [modelRef, setModelRef] = useState<string | null>(config?.reviewModel ?? null);
  const [selectedIds, setSelectedIds] = useState<string[]>(config?.reviewSkillIds ?? []);
  const [skillQuery, setSkillQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [instructions, setInstructions] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const comboboxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    setModelRef(reviewConfig.value?.reviewModel ?? null);
    setSelectedIds(reviewConfig.value?.reviewSkillIds ?? []);
    setSkillQuery('');
    setIsDropdownOpen(false);
    void loadReviewSkills(review.session.repoPath);
  }, [open, review.session.repoPath]);

  useEffect(() => {
    if (!isDropdownOpen) {
      return;
    }

    const onDocClick = (e: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', onDocClick);

    return () => document.removeEventListener('mousedown', onDocClick);
  }, [isDropdownOpen]);

  const skills = availableSkills.value;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedSkills = useMemo(() => skills.filter((skill) => selectedSet.has(skill.id)), [skills, selectedSet]);
  const filteredSkills = useMemo(() => {
    const query = skillQuery.trim().toLowerCase();
    if (!query) {
      return skills.slice(0, 40);
    }

    return skills.filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(query)).slice(0, 40);
  }, [skills, skillQuery]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of review.files) {
      additions += file.additions;
      deletions += file.deletions;
    }

    const skillTokens = selectedSkills.reduce((sum, skill) => sum + skill.estimatedTokens, 0);

    return { additions, deletions, tokens: review.estimatedTokens + skillTokens };
  }, [review.files, review.estimatedTokens, selectedSkills]);

  const toggleSkill = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleConfirm = () => {
    void updateReviewPreferences({ reviewModel: modelRef, reviewSkillIds: selectedIds });
    onConfirm({ modelRef, skillIds: selectedIds, instructions: instructions.trim() });
  };

  const remoteName = review.session.source === 'github' ? copy.sources.github : review.session.source === 'gitlab' ? copy.sources.gitlab : null;

  return (
    <Modal open={open} onOpenChange={(next) => !next && onClose()} title={copy.confirmReview.title} description={review.session.title}>
      <div class="space-y-4 text-xs">
        {/* Scope & Token Estimate */}
        <div class="grid grid-cols-3 gap-2 rounded-xl border bg-background p-3">
          <div>
            <div class="text-muted-foreground">{copy.confirmReview.files}</div>
            <div class="mt-0.5 font-semibold">{review.files.length}</div>
          </div>
          <div>
            <div class="text-muted-foreground">{copy.confirmReview.lines}</div>
            <div class="mt-0.5 font-mono font-semibold">
              <span class="text-success">{`+${totals.additions}`}</span> <span class="text-danger">{`-${totals.deletions}`}</span>
            </div>
          </div>
          <div>
            <div class="text-muted-foreground">{copy.confirmReview.estSize}</div>
            <div class="mt-0.5 font-mono font-semibold">{`~${(totals.tokens / 1000).toFixed(1)}k`}</div>
          </div>
        </div>

        {/* Model Picker */}
        <div class="space-y-1.5">
          <div class="font-medium text-muted-foreground">{copy.confirmReview.model}</div>
          <ModelSelect variant="field" value={modelRef} onChange={setModelRef} emptyLabel={copy.confirmReview.useAppDefault} />
        </div>

        {/* Searchable Multi-Select Skills Combobox */}
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="font-medium text-muted-foreground">
              {copy.confirmReview.skills} <span class="font-normal">{copy.confirmReview.optional}</span>
            </span>
            <div class="flex items-center gap-2.5">
              {selectedIds.length >= 2 && (
                <button type="button" onClick={() => setSelectedIds([])} class="text-xs text-muted-foreground hover:text-foreground">
                  {copy.confirmReview.clearAll}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  pluginSection.value = 'skills';
                  openPlugins();
                }}
                class="text-xs text-primary hover:underline"
              >
                {copy.confirmReview.manageSkills}
              </button>
            </div>
          </div>

          <div class="relative" ref={comboboxRef}>
            <div
              onClick={() => {
                inputRef.current?.focus();
                setIsDropdownOpen(true);
              }}
              class="flex min-h-9 cursor-text flex-wrap items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-primary"
            >
              {selectedSkills.map((skill) => (
                <span key={skill.id} class="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-xs">
                  <span class="max-w-36 truncate">{skill.name}</span>
                  <span class="text-muted-foreground">{`+${skill.estimatedTokens}t`}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSkill(skill.id);
                    }}
                    class="text-muted-foreground hover:text-foreground"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
              <input
                ref={inputRef}
                type="text"
                value={skillQuery}
                onFocus={() => setIsDropdownOpen(true)}
                onInput={(e) => {
                  setSkillQuery((e.target as HTMLInputElement).value);
                  setIsDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Backspace' && !skillQuery && selectedIds.length > 0) {
                    setSelectedIds((prev) => prev.slice(0, -1));
                  } else if (e.key === 'Escape' && isDropdownOpen) {
                    e.stopPropagation();
                    setIsDropdownOpen(false);
                  }
                }}
                placeholder={selectedIds.length > 0 ? copy.confirmReview.addAnotherSkill : copy.confirmReview.searchSkills(skills.length)}
                class="min-w-28 flex-1 bg-transparent py-0.5 text-xs focus:outline-none"
              />
            </div>

            {isDropdownOpen && (
              <div class="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-xl border bg-popover p-1.5 shadow-lg">
                {filteredSkills.length === 0 ? (
                  <div class="px-2.5 py-3 text-center text-muted-foreground">
                    {skillQuery.trim() ? copy.confirmReview.noSkillMatch(skillQuery.trim()) : copy.confirmReview.searchSkills(0)}
                  </div>
                ) : (
                  <>
                    {!skillQuery.trim() && skills.length > filteredSkills.length && (
                      <div class="px-2 py-1 text-[11px] text-muted-foreground">{copy.confirmReview.allSkills(filteredSkills.length, skills.length)}</div>
                    )}
                    {filteredSkills.map((skill) => {
                      const isSelected = selectedSet.has(skill.id);

                      return (
                        <button
                          key={skill.id}
                          type="button"
                          onClick={() => toggleSkill(skill.id)}
                          class={cn(
                            'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent',
                            isSelected && 'bg-accent/60'
                          )}
                        >
                          <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5">
                              <span class="truncate font-mono font-medium">{skill.name}</span>
                              <span class="shrink-0 font-mono text-muted-foreground">{`+${skill.estimatedTokens}t`}</span>
                            </div>
                            <div class="truncate text-muted-foreground">{skill.description}</div>
                          </div>
                          {isSelected && <Check size={13} class="mt-0.5 shrink-0 text-primary" />}
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </div>

          <div class="text-muted-foreground">
            {selectedIds.length === 0 ? copy.confirmReview.noSkillsHint : copy.confirmReview.selectedSkillsHint(selectedIds.length)}
          </div>
        </div>

        {/* Optional Extra Note */}
        <div class="space-y-1.5">
          <div class="font-medium text-muted-foreground">
            {copy.confirmReview.extraNoteLabel} <span class="font-normal">{copy.confirmReview.optional}</span>
          </div>
          <Input
            value={instructions}
            onInput={(e) => setInstructions((e.target as HTMLInputElement).value)}
            placeholder={copy.confirmReview.extraNotePlaceholder}
          />
        </div>

        {/* Plain Reassurance */}
        <div class="rounded-lg border border-dashed border-primary/45 bg-primary/5 px-3 py-2 text-muted-foreground">
          {remoteName ? copy.confirmReview.reassuranceRemote(remoteName) : copy.confirmReview.reassuranceLocal}
        </div>

        <div class="flex items-center justify-end gap-2 border-t pt-3">
          <Button variant="outline" onClick={onClose}>
            {copy.thread.cancel}
          </Button>
          <Button onClick={handleConfirm}>{copy.confirmReview.startReview}</Button>
        </div>
      </div>
    </Modal>
  );
}
