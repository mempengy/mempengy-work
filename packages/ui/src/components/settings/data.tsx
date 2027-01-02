import { cn } from '@/lib/utils';
import { CircleCheck } from 'lucide-react';
import { signal } from '@preact/signals-react';
import { useEffect, useState } from 'react';
import type { DataProgress, DataUsage, ImportPreview } from '@mempengy/shared/ipc';
import type { StorageUsage } from '@mempengy/shared/storage-limits';
import { api } from '@/api';
import { renderSurface } from '@/surface';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { errText } from './shared';
import { Alert } from '../ui/alert';
import { personaName } from '../../state';
import { copy } from '@mempengy/themes/active';
import { ClearDialog, ROW, ClearSection } from './data-clear';
import { ResetRow } from './data-reset';
import { bytes } from './bytes';

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg bg-muted/60 px-3.5 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-xl font-medium">{value}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </div>
    </div>
  );
}

/** What the user has stored on a server that limits it, with how much of the quota that is. */
function StorageStat({ storage }: { storage: StorageUsage }) {
  const { usedBytes, quotaBytes, maxUploadBytes } = storage;
  const fraction = quotaBytes ? Math.min(1, usedBytes / quotaBytes) : 0;

  return (
    <div className="mt-2.5 rounded-lg bg-muted/60 px-3.5 py-2.5">
      <div className="text-xs text-muted-foreground">{copy.settings.data.storage}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-xl font-medium">{bytes(usedBytes)}</span>
        {quotaBytes !== undefined && <span className="text-xs text-muted-foreground">{copy.settings.data.storageOf(bytes(quotaBytes))}</span>}
      </div>
      {quotaBytes !== undefined && (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-border"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={quotaBytes}
          aria-valuenow={usedBytes}
        >
          <div
            className={cn('h-full rounded-full transition-[width] duration-300', fraction >= 0.9 ? 'bg-destructive' : 'bg-primary')}
            style={{ width: `${fraction * 100}%` }}
          />
        </div>
      )}
      {maxUploadBytes !== undefined && <div className="mt-1.5 text-xs text-muted-foreground">{copy.settings.data.maxUpload(bytes(maxUploadBytes))}</div>}
    </div>
  );
}

/** The export or import now running, or just ended. Kept here so closing and reopening Settings does not lose it. */
const job = signal<DataProgress | null>(null);

const date = (time: number) => new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

function etaLabel(secondsLeft: number): string {
  return secondsLeft < 60 ? copy.settings.data.progress.underMinute : copy.settings.data.progress.minutes(Math.round(secondsLeft / 60));
}

function phaseLead(progress: DataProgress): string {
  if (!progress.phase) {
    return copy.common.starting;
  }

  const counted = progress.total
    ? copy.settings.data.progress.counted(Math.min(progress.done ?? 0, progress.total).toLocaleString(), progress.total.toLocaleString())
    : '';

  return `${progress.phase}${counted}`;
}

function progressTitle(progress: DataProgress, isExporting: boolean): string {
  if (progress.op !== 'import' || isExporting) {
    return copy.settings.data.progress.exporting;
  }

  return progress.phase === copy.system.import.checking ? copy.settings.data.progress.checkingFile : copy.settings.data.progress.importing;
}

function ProgressRow({ p, onCancel }: { p: DataProgress; onCancel: () => void }) {
  const [started] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 1000);

    return () => clearInterval(timer);
  }, []);
  const exporting = p.op === 'export';
  const finishing = p.stage === 'finishing';
  const pct = p.totalBytes ? Math.min(99, Math.round((p.bytes / p.totalBytes) * 100)) : 0;
  const elapsed = (Date.now() - started) / 1000;
  const left = elapsed > 10 && p.bytes > 0 && p.totalBytes > p.bytes ? (elapsed * (p.totalBytes - p.bytes)) / p.bytes : 0;
  const eta = left ? etaLabel(left) : '';
  const lead = finishing ? copy.settings.data.progress.finishing : phaseLead(p);

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{progressTitle(p, exporting)}</div>
        <div className="text-xs text-muted-foreground" aria-live="polite">
          {lead}
        </div>
        <div
          className="mt-2 h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={finishing ? undefined : pct}
          aria-label={exporting ? copy.settings.data.progress.exportLabel : copy.settings.data.progress.importLabel}
        >
          {finishing ? (
            <div className="h-full w-[30%] rounded-full bg-primary animate-[sweep_1.2s_ease-in-out_infinite_alternate]" />
          ) : (
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
          )}
        </div>
        {!finishing && (
          <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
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
  const counts = preview?.counts;
  const fresh = preview && counts ? counts.chats - preview.existingChats : 0;

  return (
    <Modal
      open={!!preview}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={copy.settings.data.import.title}
      description={preview ? copy.settings.data.import.from(preview.fileName, date(preview.exportedAt), preview.appVersion) : undefined}
    >
      {preview && counts && (
        <>
          <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
            <li>
              {copy.settings.data.import.chats(counts.chats)}
              {preview.existingChats ? copy.settings.data.import.alreadyHere(preview.existingChats) : ''}
            </li>
            <li>{copy.settings.data.import.documents(counts.artifacts, counts.projects)}</li>
            <li>{copy.settings.data.import.files(counts.attachments, counts.workspaceFiles)}</li>
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">{copy.settings.data.import.summary(fresh, personaName())}</p>
          <div className="mt-4 flex justify-end gap-2">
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

/** The export or import under way, followed from the main process. */
function useDataProgress() {
  const progress = job.value;
  useEffect(() => {
    void api.data.status().then(
      (current) => (current && (current.stage === 'running' || current.stage === 'finishing') ? (job.value = current) : null),
      () => {}
    );
    if (window.pengy) {
      return window.pengy.on('data:progress', (progress) => (job.value = progress));
    }

    const handleProgress = (e: Event) => (job.value = (e as CustomEvent<DataProgress>).detail);
    window.addEventListener('fake:data-progress', handleProgress);

    return () => window.removeEventListener('fake:data-progress', handleProgress);
  }, []);

  return progress;
}

const failed = (op: 'export' | 'import') => (e: unknown) => ({ op, stage: 'error', bytes: 0, totalBytes: 0, message: errText(e) }) as DataProgress;

function useBackupActions() {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [pickError, setPickError] = useState('');
  const startExport = async () => {
    setPickError('');
    const result = await api.data.export().catch(failed('export'));
    if (result) {
      job.value = result;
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
    job.value = await api.data.import().catch(failed('import'));
  };

  return { preview, pickError, startExport, pickImport, runImport, closePreview: () => setPreview(null) };
}

/** A finished job's result, with what it produced. */
function Finished({ title, detail, isTruncated = false }: { title: string; detail: string; isTruncated?: boolean }) {
  return (
    <div className={ROW}>
      <CircleCheck size={18} className="shrink-0 text-success" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{title}</div>
        <div className={cn('text-xs text-muted-foreground', isTruncated && 'truncate')}>{detail}</div>
      </div>
    </div>
  );
}

function ActionRow({ title, detail, action, onClick }: { title: string; detail: string; action: string; onClick: () => void }) {
  return (
    <div className={ROW}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{detail}</div>
      </div>
      <Button variant="outline" onClick={onClick}>
        {action}
      </Button>
    </div>
  );
}

function BackupChoices({ progress, actions }: { progress: DataProgress | null; actions: ReturnType<typeof useBackupActions> }) {
  if (progress?.op === 'import' && progress.stage === 'done') {
    return <Finished title={copy.settings.data.backup.imported} detail={copy.settings.data.backup.restarting(progress.message)} />;
  }

  const isExportFailed = progress?.op === 'export' && progress.stage === 'error';

  return (
    <>
      {progress?.op === 'export' && progress.stage === 'done' && (
        <Finished title={copy.settings.data.backup.exported} detail={`${(progress.path ?? '').split('/').pop()} · ${bytes(progress.bytes)}`} isTruncated />
      )}
      <ActionRow
        title={copy.settings.data.exportAll}
        detail={copy.settings.data.backup.exportDetail}
        action={isExportFailed ? copy.common.tryAgain : copy.settings.data.backup.export}
        onClick={() => void actions.startExport()}
      />
      <ActionRow
        title={copy.settings.data.backup.import}
        detail={copy.settings.data.backup.importDetail}
        action={copy.common.chooseFile}
        onClick={() => void actions.pickImport()}
      />
      {progress?.stage === 'error' && <Alert>{progress.message}</Alert>}
      {actions.pickError && <Alert>{actions.pickError}</Alert>}
    </>
  );
}

export function Data() {
  const [usage, setUsage] = useState<DataUsage | null>(null);
  const [open, setOpen] = useState(false);
  const progress = useDataProgress();
  const busy = progress?.stage === 'running' || progress?.stage === 'finishing';
  const actions = useBackupActions();
  const isWeb = renderSurface() === 'web';
  useEffect(() => void api.data.usage().then(setUsage, () => {}), [progress?.stage]);

  return (
    <div className="space-y-6">
      <section>
        <div className="grid grid-cols-2 gap-2.5">
          <Stat
            label={copy.settings.data.chats}
            value={usage ? bytes(usage.history) : '…'}
            note={usage ? copy.settings.data.chatCount(usage.chats) : undefined}
          />
          <Stat label={copy.settings.data.workspaceFiles} value={usage ? bytes(usage.workspaces) : '…'} />
        </div>
        {usage?.storage && <StorageStat storage={usage.storage} />}
        {!isWeb && <p className="mt-2 text-xs text-muted-foreground">{copy.settings.data.local}</p>}
      </section>
      {!isWeb && (
        <>
          <section>
            <h4 className="text-[13px] font-medium">{copy.settings.data.backup.title}</h4>
            <p className="mt-0.5 text-xs text-muted-foreground">{copy.settings.data.backup.detail}</p>
            <div className="mt-3 space-y-2">
              {busy && progress ? (
                <ProgressRow p={progress} onCancel={() => void api.data.cancel()} />
              ) : (
                <BackupChoices progress={progress ?? null} actions={actions} />
              )}
            </div>
          </section>
          <ClearSection isBusy={busy} onOpen={() => setOpen(true)} />
          <ResetRow isBusy={busy} />
          <ClearDialog open={open} onOpenChange={setOpen} usage={usage} onExport={() => void actions.startExport()} />
          <ImportDialog preview={actions.preview} onClose={actions.closePreview} onConfirm={() => void actions.runImport()} />
        </>
      )}
    </div>
  );
}
