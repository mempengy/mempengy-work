import { CircleCheck } from 'lucide-preact';
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import type { DataProgress, DataUsage, ImportPreview } from '../../../../shared/ipc';
import { api } from '@/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Modal } from '../ui/dialog';
import { errText } from './shared';
import { Alert } from '../ui/alert';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';

const CONFIRM_WORD = 'clear';

export const bytes = (n: number) =>
  n >= 1e9 ? `${+(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : '0 MB';

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div class="rounded-lg bg-muted/60 px-3.5 py-2.5">
      <div class="text-xs text-muted-foreground">{label}</div>
      <div class="mt-0.5 flex items-baseline gap-1.5">
        <span class="text-xl font-medium">{value}</span>
        {note && <span class="text-xs text-muted-foreground">{note}</span>}
      </div>
    </div>
  );
}

function ClearDialog({
  open,
  onOpenChange,
  usage,
  onExport
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  usage: DataUsage | null;
  onExport: () => void;
}) {
  const [word, setWord] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setWord('');
      setError('');
      setBusy(false);
    }
  }, [open]);
  const submit = async () => {
    if (busy) {
      return;
    }

    if (word.trim().toLowerCase() !== CONFIRM_WORD) {
      return setError(copy.settings.data.clear.typeConfirm(CONFIRM_WORD));
    }

    setBusy(true);
    try {
      await api.data.clear();
    } catch (e) {
      setBusy(false);
      setError(errText(e));
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={copy.settings.data.clear.title} description={copy.settings.data.clear.warning(personaName())}>
      <div class="grid grid-cols-2 gap-2.5 text-xs leading-relaxed">
        <div class="rounded-lg bg-danger/10 px-3 py-2.5">
          <div class="mb-1 font-medium text-danger">{copy.settings.data.clear.deleted}</div>
          <ul class="list-disc pl-4">
            <li>{copy.settings.data.clear.chats(usage ? copy.settings.data.chatCount(usage.chats) : copy.settings.data.clear.everyChat)}</li>
            <li>{copy.settings.data.clear.usageStats}</li>
            <li>{copy.settings.data.clear.artifacts}</li>
            <li>{copy.settings.data.clear.files(personaName(), usage ? ` (${bytes(usage.workspaces)})` : '')}</li>
          </ul>
        </div>
        <div class="rounded-lg bg-muted/60 px-3 py-2.5">
          <div class="mb-1 font-medium">{copy.settings.data.clear.stays}</div>
          <ul class="list-disc pl-4">
            <li>{copy.settings.data.clear.settings}</li>
            <li>{copy.settings.data.clear.memory}</li>
            <li>{copy.settings.data.clear.folders}</li>
          </ul>
        </div>
      </div>
      <p class="mt-3 text-xs text-muted-foreground">
        {copy.settings.data.clear.copyFirst}{' '}
        <button
          class="text-primary underline-offset-2 hover:underline"
          onClick={() => {
            onOpenChange(false);

            return onExport();
          }}
        >
          {copy.settings.data.exportAll}
        </button>
      </p>
      <label class="mt-4 block text-xs font-medium" for="clear-confirm">
        {copy.settings.data.clear.type}
        <span class="font-mono">{CONFIRM_WORD}</span>
        {copy.settings.data.clear.toConfirm}
      </label>
      <Input
        id="clear-confirm"
        class="mt-1 h-8 text-xs"
        placeholder={CONFIRM_WORD}
        autocomplete="off"
        spellcheck={false}
        value={word}
        onInput={(e) => {
          setWord((e.target as HTMLInputElement).value);

          return setError('');
        }}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      {error && <Alert class="mt-2">{error}</Alert>}
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {copy.common.cancel}
        </Button>
        <Button variant="danger" class="border-transparent bg-danger text-on-color hover:bg-danger hover:opacity-90" onClick={() => void submit()}>
          {busy ? copy.settings.data.clear.clearing : copy.settings.data.clear.action}
        </Button>
      </div>
    </Modal>
  );
}

/** The export or import now running, or just ended. Kept here so closing and reopening Settings does not lose it. */
const job = signal<DataProgress | null>(null);

const date = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

function ProgressRow({ p, onCancel }: { p: DataProgress; onCancel: () => void }) {
  const [started] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);

    return () => clearInterval(t);
  }, []);
  const exporting = p.op === 'export';
  const finishing = p.stage === 'finishing';
  const pct = p.totalBytes ? Math.min(99, Math.round((p.bytes / p.totalBytes) * 100)) : 0;
  const elapsed = (Date.now() - started) / 1000;
  const left = elapsed > 10 && p.bytes > 0 && p.totalBytes > p.bytes ? (elapsed * (p.totalBytes - p.bytes)) / p.bytes : 0;
  const eta = left ? (left < 60 ? copy.settings.data.progress.underMinute : copy.settings.data.progress.minutes(Math.round(left / 60))) : '';
  const lead = finishing
    ? copy.settings.data.progress.finishing
    : p.phase
      ? `${p.phase}${p.total ? copy.settings.data.progress.counted(Math.min(p.done ?? 0, p.total).toLocaleString(), p.total.toLocaleString()) : ''}`
      : copy.common.starting;

  return (
    <div class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-[13px] font-medium">
          {p.op === 'import' && !exporting
            ? p.phase === copy.system.import.checking
              ? copy.settings.data.progress.checkingFile
              : copy.settings.data.progress.importing
            : copy.settings.data.progress.exporting}
        </div>
        <div class="text-xs text-muted-foreground" aria-live="polite">
          {lead}
        </div>
        <div
          class="mt-2 h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={finishing ? undefined : pct}
          aria-label={exporting ? copy.settings.data.progress.exportLabel : copy.settings.data.progress.importLabel}
        >
          {finishing ? (
            <div class="h-full w-[30%] rounded-full bg-primary animate-[sweep_1.2s_ease-in-out_infinite_alternate]" />
          ) : (
            <div class="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
          )}
        </div>
        {!finishing && (
          <div class="mt-1.5 flex justify-between text-xs text-muted-foreground">
            <span>{p.totalBytes ? copy.settings.data.progress.bytes(bytes(p.bytes), bytes(p.totalBytes)) : ''}</span>
            <span>{eta}</span>
          </div>
        )}
      </div>
      {!(p.op === 'import' && finishing) && (
        <Button variant="outline" onClick={onCancel}>
          {copy.common.cancel}
        </Button>
      )}
    </div>
  );
}

function ImportDialog({ preview, onClose, onConfirm }: { preview: ImportPreview | null; onClose: () => void; onConfirm: () => void }) {
  const c = preview?.counts;
  const fresh = preview && c ? c.chats - preview.existingChats : 0;

  return (
    <Modal
      open={!!preview}
      onOpenChange={(o) => !o && onClose()}
      title={copy.settings.data.import.title}
      description={preview ? copy.settings.data.import.from(preview.fileName, date(preview.exportedAt), preview.appVersion) : undefined}
    >
      {preview && c && (
        <>
          <ul class="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
            <li>
              {copy.settings.data.import.chats(c.chats)}
              {preview.existingChats ? copy.settings.data.import.alreadyHere(preview.existingChats) : ''}
            </li>
            <li>{copy.settings.data.import.documents(c.artifacts, c.projects)}</li>
            <li>{copy.settings.data.import.files(c.attachments, c.workspaceFiles)}</li>
            <li>{copy.settings.data.import.memoryNotes(c.memoryNotes)}</li>
          </ul>
          <p class="mt-3 text-xs text-muted-foreground">{copy.settings.data.import.summary(fresh, personaName())}</p>
          <div class="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {copy.common.cancel}
            </Button>
            <Button onClick={onConfirm}>{copy.settings.data.import.action}</Button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function Data() {
  const [usage, setUsage] = useState<DataUsage | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [pickError, setPickError] = useState('');
  const p = job.value;
  const busy = p?.stage === 'running' || p?.stage === 'finishing';
  useEffect(() => void api.data.usage().then(setUsage, () => {}), [p?.stage]);
  useEffect(() => {
    void api.data.status().then(
      (s) => (s && (s.stage === 'running' || s.stage === 'finishing') ? (job.value = s) : null),
      () => {}
    );
    if (window.pengy) {
      return window.pengy.on('data:progress', (n) => (job.value = n));
    }

    const h = (e: Event) => (job.value = (e as CustomEvent<DataProgress>).detail);
    window.addEventListener('fake:data-progress', h);

    return () => window.removeEventListener('fake:data-progress', h);
  }, []);

  const startExport = async () => {
    setPickError('');
    const r = await api.data.export().catch((e) => ({ op: 'export', stage: 'error', bytes: 0, totalBytes: 0, message: errText(e) }) as DataProgress);
    if (r) {
      job.value = r;
    }
  };

  const pickImport = async () => {
    setPickError('');
    try {
      setPreview(await api.data.importPick());
    } catch (e) {
      setPickError(errText(e));
    }
  };

  const runImport = async () => {
    setPreview(null);
    job.value = { op: 'import', stage: 'running', phase: copy.system.import.checking, bytes: 0, totalBytes: 0 };
    const r = await api.data.import().catch((e) => ({ op: 'import', stage: 'error', bytes: 0, totalBytes: 0, message: errText(e) }) as DataProgress);
    job.value = r;
  };

  const cancel = () => void api.data.cancel();
  const ended = p && !busy;
  const row = 'flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3';

  return (
    <div class="space-y-6">
      <section>
        <div class="grid grid-cols-2 gap-2.5">
          <Stat
            label={copy.settings.data.chats}
            value={usage ? bytes(usage.history) : '…'}
            note={usage ? copy.settings.data.chatCount(usage.chats) : undefined}
          />
          <Stat label={copy.settings.data.workspaceFiles} value={usage ? bytes(usage.workspaces) : '…'} />
        </div>
        <p class="mt-2 text-xs text-muted-foreground">{copy.settings.data.local}</p>
      </section>
      <section>
        <h4 class="text-[13px] font-medium">{copy.settings.data.backup.title}</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.data.backup.detail}</p>
        <div class="mt-3 space-y-2">
          {busy && p ? (
            <ProgressRow p={p} onCancel={cancel} />
          ) : ended && p.op === 'import' && p.stage === 'done' ? (
            <div class={row}>
              <CircleCheck size={18} class="shrink-0 text-success" />
              <div class="min-w-0 flex-1">
                <div class="text-[13px] font-medium">{copy.settings.data.backup.imported}</div>
                <div class="text-xs text-muted-foreground">{copy.settings.data.backup.restarting(p.message)}</div>
              </div>
            </div>
          ) : (
            <>
              {ended && p.op === 'export' && p.stage === 'done' && (
                <div class={row}>
                  <CircleCheck size={18} class="shrink-0 text-success" />
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-medium">{copy.settings.data.backup.exported}</div>
                    <div class="truncate text-xs text-muted-foreground">
                      {(p.path ?? '').split('/').pop()} · {bytes(p.bytes)}
                    </div>
                  </div>
                </div>
              )}
              <div class={row}>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{copy.settings.data.exportAll}</div>
                  <div class="text-xs text-muted-foreground">{copy.settings.data.backup.exportDetail}</div>
                </div>
                <Button variant="outline" onClick={() => void startExport()}>
                  {ended && p.op === 'export' && p.stage === 'error' ? copy.common.tryAgain : copy.settings.data.backup.export}
                </Button>
              </div>
              <div class={row}>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{copy.settings.data.backup.import}</div>
                  <div class="text-xs text-muted-foreground">{copy.settings.data.backup.importDetail}</div>
                </div>
                <Button variant="outline" onClick={() => void pickImport()}>
                  {copy.common.chooseFile}
                </Button>
              </div>
              {ended && p.stage === 'error' && <Alert>{p.message}</Alert>}
              {pickError && <Alert>{pickError}</Alert>}
            </>
          )}
        </div>
      </section>
      <section>
        <h4 class="text-[13px] font-medium">{copy.settings.data.clear.section}</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.data.clear.sectionDetail}</p>
        <div class={`mt-3 ${row} border-danger/30`}>
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-medium">{copy.settings.data.clear.action}</div>
            <div class="text-xs text-muted-foreground">{busy ? copy.settings.data.clear.unavailable : copy.settings.data.clear.explain(personaName())}</div>
          </div>
          <Button variant="danger" disabled={busy} onClick={() => setOpen(true)}>
            {copy.settings.data.clear.open}
          </Button>
        </div>
      </section>
      <ClearDialog open={open} onOpenChange={setOpen} usage={usage} onExport={() => void startExport()} />
      <ImportDialog preview={preview} onClose={() => setPreview(null)} onConfirm={() => void runImport()} />
    </div>
  );
}
