import { useEffect, useState } from 'react';
import type { GithubSkillPreview, PluginPreview } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { copy } from '@mempengy/themes/active';
import { Contents } from '../settings/plugin-detail';
import type { Preview } from './approval-words';

type Staged = { kind: 'plugin'; plugin: PluginPreview } | { kind: 'skill'; skill: GithubSkillPreview; text: string };

async function load({ source, key, fingerprint }: Extract<Preview, { kind: 'staged' }>): Promise<Staged | null> {
  if (source === 'plugin') {
    const plugin = await api.plugins.staged(key);

    return plugin?.fingerprint === fingerprint ? { kind: 'plugin', plugin } : null;
  }

  const staged = await api.skills.stagedGithub(key);

  return staged?.preview.fingerprint === fingerprint ? { kind: 'skill', skill: staged.preview, text: staged.text } : null;
}

/** What an install would bring, as the app fetched it, so the card never relies on what the model says about it. */
export function StagedPreview({ preview }: { preview: Extract<Preview, { kind: 'staged' }> }) {
  const { source, key, fingerprint } = preview;
  const [staged, setStaged] = useState<Staged | null | undefined>(undefined);

  useEffect(() => {
    void load({ kind: 'staged', source, key, fingerprint }).then(setStaged, () => setStaged(null));
  }, [source, key, fingerprint]);

  if (!staged) {
    return <p className="mt-2 text-xs text-muted-foreground">{staged === null ? copy.chat.approval.previewGone : copy.chat.approval.previewLoading}</p>;
  }

  if (staged.kind === 'plugin') {
    return (
      <div className="mt-2 grid max-h-72 gap-2 overflow-auto">
        <p className="text-[13px]">{staged.plugin.description}</p>
        <Contents preview={staged.plugin} />
      </div>
    );
  }

  return (
    <div className="mt-2 grid gap-1">
      <p className="text-[13px] font-medium">{staged.skill.name}</p>
      <p className="text-xs text-muted-foreground">{copy.chat.approval.fromRepository(staged.skill.repo, staged.skill.files)}</p>
      <pre className="max-h-48 select-text overflow-auto whitespace-pre-wrap rounded-md border border-border/70 bg-muted/50 px-3 py-2 font-mono text-xs">
        {staged.text}
      </pre>
    </div>
  );
}
