import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { type Decision } from '@mempengy/shared/events';
import { type Request } from '@mempengy/shared/transcript';
import { personaName } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Collapse } from '../ui/motion';
import { copy } from '@mempengy/themes/active';
import { toolInput } from './tool-words';
import { RequestPreview } from './RequestPreview';
import { StagedPreview } from './StagedPreview';
import { type Preview } from './approval-words';

const BOX = 'mt-2 max-h-48 overflow-auto rounded-md border border-border/70 bg-muted/50 px-3 py-2 text-[13px]';

function PreviewBody({ preview }: { preview: Exclude<Preview, { kind: 'command' }> }) {
  if (preview.kind === 'text') {
    return <div className={cn(BOX, 'select-text whitespace-pre-wrap break-words')}>{preview.text}</div>;
  }

  if (preview.kind === 'staged') {
    return <StagedPreview preview={preview} />;
  }

  if (preview.kind === 'changes') {
    return (
      <div className={cn(BOX, 'select-text space-y-3 whitespace-pre-wrap break-words')}>
        {preview.changes.map((change, i) => (
          <div key={i}>
            <p className="text-xs text-muted-foreground">{copy.chat.approval.before}</p>
            <p className="text-muted-foreground line-through">{change.before}</p>
            <p className="mt-1 text-xs text-muted-foreground">{copy.chat.approval.after}</p>
            <p>{change.after}</p>
            {change.isEverywhere && <p className="mt-1 text-xs text-warning">{copy.chat.approval.everywhere}</p>}
          </div>
        ))}
      </div>
    );
  }

  if (!preview.fields.length) {
    return null;
  }

  return (
    <dl className={cn(BOX, 'select-text space-y-1.5')}>
      {preview.fields.map((field) => (
        <div key={field.label}>
          <dt className="text-xs text-muted-foreground">{field.label}</dt>
          <dd className="whitespace-pre-wrap break-words">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The call exactly as it will run, for whoever wants to check it. */
function TechnicalDetails({ request }: { request: Request }) {
  const [isOpen, setOpen] = useState(false);
  const input = toolInput(request.call.name, request.call.args);
  if (!input) {
    return null;
  }

  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <ChevronDown size={12} className={cn('transition-transform', isOpen && 'rotate-180')} />
        {copy.chat.approval.details}
      </button>
      <Collapse open={isOpen}>
        <pre className={cn(BOX, 'select-text whitespace-pre-wrap font-mono text-xs')}>
          {request.call.name}
          {'\n'}
          {input}
        </pre>
      </Collapse>
    </div>
  );
}

export function ApprovalPreview({ request, preview }: { request: Request; preview: Preview }) {
  if (preview.kind === 'command') {
    return <RequestPreview name={request.call.name} args={request.call.args} />;
  }

  return (
    <>
      <PreviewBody preview={preview} />
      <TechnicalDetails request={request} />
    </>
  );
}

/** Turns the request down and says what to do instead. */
export function ReplyBox({ send }: { send: (decisions: Decision[]) => void }) {
  const [note, setNote] = useState('');
  const sendNote = () => {
    const text = note.trim();
    if (text) {
      send([{ type: 'reject', message: `The user did not allow this as it is. They said: ${text}` }]);
    }
  };

  return (
    <div className="mt-2.5 flex items-center gap-2">
      <Input
        value={note}
        placeholder={copy.chat.approval.replyPlaceholder(personaName())}
        aria-label={copy.chat.approval.replyLabel(personaName())}
        onChange={(e) => setNote((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            sendNote();
          }
        }}
      />
      <Button variant="outline" size="sm" disabled={!note.trim()} onClick={sendNote}>
        {copy.common.send}
      </Button>
    </div>
  );
}
