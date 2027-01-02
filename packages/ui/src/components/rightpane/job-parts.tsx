import { useEffect, useState } from 'react';
import { Check, CircleCheck, CircleStop, CircleX, Copy, ExternalLink, Loader2, Square, Unlink } from 'lucide-react';
import { killJob } from '@/jobs';
import { openTab } from '@/tabs';
import { tabForAddress } from '@/contrib-host/registry';
import { ago, elapsed } from '@/lib/format';
import { places } from '@/state/library';
import { closeTunnel, ensureTunnelsLoaded, openTunnel, tunnelFor } from '@/tunnels';
import type { JobInfo } from '@mempengy/shared/ipc';
import { placeOf } from '@mempengy/shared/place-id';
import { Button } from '../ui/button';
import { copy } from '@mempengy/themes/active';

/** Opens the page a job listens on, in the tab of whichever feature shows pages. */
function openPortTab(threadId: string, port: number | undefined) {
  const tab = port ? tabForAddress(`http://localhost:${port}`, threadId) : undefined;
  if (tab) {
    openTab(threadId, tab);
  }
}

function canTunnelJob(threadId: string): boolean {
  const placeId = placeOf(threadId);
  if (!placeId || !window.pengy) {
    return false;
  }

  return Boolean(places.value.find((host) => host.id === placeId)?.capabilities.includes('portTunnel'));
}

export function JobIcon({ status }: { status: JobInfo['status'] }) {
  if (status === 'running') {
    return <Loader2 size={14} className="shrink-0 animate-spin text-primary motion-reduce:animate-none" />;
  }

  if (status === 'exited') {
    return <CircleCheck size={14} className="shrink-0 text-success" />;
  }

  return status === 'killed' ? (
    <CircleStop size={14} className="shrink-0 text-muted-foreground" />
  ) : (
    <CircleX size={14} className="shrink-0 text-destructive" />
  );
}

export function statusText(job: JobInfo): string {
  if (job.status === 'running') {
    const time = elapsed(job.startedAt, null);

    return job.lastOutputAt ? copy.pane.jobs.runningFor(time, ago(job.lastOutputAt)) : copy.pane.jobs.silentFor(time);
  }

  const time = elapsed(job.startedAt, job.endedAt);
  const when = ago(job.endedAt ?? job.startedAt);
  if (job.status === 'exited') {
    return copy.pane.jobs.done(time, when);
  }

  return job.status === 'killed' ? copy.pane.jobs.stopped(time, when) : copy.pane.jobs.failed(job.exitCode ?? '?', time, when);
}

/** What can be done to a running job: open the port it serves (via local tunnel on Desktop clouds), and stop it. */
export function JobActions({ job }: { job: JobInfo }) {
  const [hasCopied, setHasCopied] = useState(false);
  const isTunnelable = Boolean(job.port && canTunnelJob(job.threadId));

  useEffect(() => {
    if (isTunnelable) {
      ensureTunnelsLoaded();
    }
  }, [isTunnelable]);

  if (job.status !== 'running') {
    return null;
  }

  const tunnel = isTunnelable && job.port ? tunnelFor(job.threadId, job.port) : undefined;
  const copyTunnelUrl = () => {
    if (!tunnel) {
      return;
    }

    void navigator.clipboard?.writeText(tunnel.url);
    setHasCopied(true);
    setTimeout(() => setHasCopied(false), 1500);
  };

  return (
    <>
      {job.port && isTunnelable && (
        <>
          <Button
            variant="ghost"
            size="sm"
            title={tunnel ? copy.pane.jobs.openTunneledUrl(tunnel.url) : copy.pane.jobs.openTunnel(job.port)}
            onClick={() => void openTunnel(job.threadId, job.port!, true)}
          >
            <ExternalLink size={13} /> :{tunnel ? tunnel.localPort : job.port}
          </Button>
          {tunnel && (
            <>
              <Button
                variant="ghost"
                size="icon"
                title={hasCopied ? copy.pane.jobs.copiedTunnelUrl : copy.pane.jobs.copyTunnelUrl(tunnel.url)}
                aria-label={copy.pane.jobs.copyTunnelUrl(tunnel.url)}
                onClick={copyTunnelUrl}
              >
                {hasCopied ? <Check size={12} /> : <Copy size={12} />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title={copy.pane.jobs.closeTunnel}
                aria-label={copy.pane.jobs.closeTunnel}
                onClick={() => closeTunnel(job.threadId, job.port!)}
              >
                <Unlink size={12} />
              </Button>
            </>
          )}
        </>
      )}
      {job.port && !isTunnelable && (
        <Button variant="ghost" size="sm" title={copy.pane.jobs.openPort(job.port)} onClick={() => openPortTab(job.threadId, job.port)}>
          <ExternalLink size={13} /> :{job.port}
        </Button>
      )}
      <Button variant="ghost" size="icon" title={copy.pane.jobs.stop} aria-label={copy.pane.jobs.stop} onClick={() => void killJob(job.id)}>
        <Square size={12} fill="currentColor" />
      </Button>
    </>
  );
}
