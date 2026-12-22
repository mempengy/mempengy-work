import { useEffect, useState } from 'preact/hooks'
import type { ComputerPermission, ComputerStatus } from '../../../../shared/ipc'
import { api } from '@/api'
import { settings, updateSettings } from '@/state'
import { Button } from '../ui/button'
import { Switch } from '../ui/switch'
import { Dot } from './shared'
import { personaName } from '../../state'
import { theme } from '../../../../themes/active'

const PERMISSIONS: { id: ComputerPermission; label: string; why: string }[] = [
  { id: 'accessibility', label: 'Accessibility', why: 'To click and type in other apps.' },
  { id: 'screen', label: 'Screen Recording', why: 'To see the windows of the apps you allow.' }
]

export function ComputerUseSettings() {
  const s = settings.value!
  const [status, setStatus] = useState<ComputerStatus | null>(null)
  useEffect(() => {
    // The permissions are switched on in System Settings, so look again whenever the user comes back.
    const refresh = () => void api.computer.status().then(setStatus)
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const supported = status?.supported !== false
  return (
    <div class="space-y-6">
      <section>
        <div class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-medium">Let chats use other apps</div>
            <div class="text-xs text-muted-foreground">
              {supported
                ? `${personaName()} can see and control the windows of apps you allow. This is outside the command sandbox, and screenshots of those windows are sent to your model provider.`
                : 'Only available on a Mac.'}
            </div>
          </div>
          <Switch on={s.computerUse} onChange={(computerUse) => void updateSettings({ computerUse })} label="Let chats use other apps" disabled={!supported} />
        </div>
      </section>
      {supported && (
        <section>
          <h4 class="text-[13px] font-medium">macOS permissions</h4>
          <p class="mt-0.5 text-xs text-muted-foreground">{`Turn these on in System Settings. Restart ${theme.brand.shortName} if a change does not show.`}</p>
          <div class="mt-3 divide-y rounded-lg border bg-card">
            {PERMISSIONS.map((p) => (
              <div key={p.id} class="flex items-center gap-3 px-3.5 py-3">
                <Dot on={!!status?.[p.id]} />
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{p.label}</div>
                  <div class="text-xs text-muted-foreground">{status?.[p.id] ? 'Allowed.' : p.why}</div>
                </div>
                {!status?.[p.id] && (
                  <Button size="sm" variant="outline" onClick={() => void api.computer.openPermission(p.id).then(setStatus)}>
                    Open System Settings
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <section>
        <h4 class="text-[13px] font-medium">What is allowed</h4>
        <ul class="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>Each chat asks you before its first use of an app, in every permission mode.</li>
          <li>{`Terminals, code editors, browsers, password managers, System Settings, other AI agents and ${theme.brand.shortName} itself are always refused. The list cannot cover every app, so read what you are asked to allow.`}</li>
          <li>Apps stay in the background. To stop, use Stop or press ⌃⌥⌘⎋.</li>
          <li>Needs a model that can see images. Plan mode can look, but changes nothing.</li>
        </ul>
      </section>
    </div>
  )
}
