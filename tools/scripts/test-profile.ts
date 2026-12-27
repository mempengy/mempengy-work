import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings } from '@mempengy/core/settings';
import { profileBlock } from '@mempengy/core/instructions';
import { agentKey } from '@mempengy/core/agent/agent-key';

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));
const cipher = { available: () => false, encrypt: (plain: string) => plain, decrypt: (encoded: string) => encoded };
const dir = mkdtempSync(join(tmpdir(), 'profile-'));
const settings = new Settings(dir, cipher);
ok(settings.profile.personaName === 'Pengy' && settings.profile.tone === '' && settings.profile.userName === '', 'defaults');
settings.setProfile({ personaName: '  Nova ', tone: ' warm ', userName: ' Sam ' });
ok(settings.profile.personaName === 'Nova' && settings.profile.tone === 'warm' && settings.profile.userName === 'Sam', 'values trimmed');
settings.setProfile({ tone: 'dry' });
ok(settings.profile.personaName === 'Nova' && settings.profile.tone === 'dry', 'patch keeps other fields');
ok(new Settings(dir, cipher).profile.personaName === 'Nova', 'persisted');
settings.setProfile({ personaName: '   ' });
ok(settings.profile.personaName === 'Pengy', 'blank name resets');
let threw = false;
try {
  settings.setProfile({ tone: 'x'.repeat(501) });
} catch {
  threw = true;
}

ok(threw && settings.profile.tone === 'dry', 'over-long tone rejected');
ok(profileBlock({ personaName: 'Pengy', tone: '', userName: '' }) === '', 'defaults add nothing to the prompt');
const block = profileBlock({ personaName: 'Nova', tone: 'warm', userName: 'Sam' });
ok(block.includes('Nova') && block.includes('warm') && block.includes('Sam') && block.startsWith('<persona>'), 'block carries all three');
const base = {
  workspace: null,
  model: 'm',
  variant: '',
  contextLimit: 1,
  permission: 'ask',
  sandbox: { enabled: true, network: false },
  externalTools: [],
  skillSources: []
} as unknown as Parameters<typeof agentKey>[0];
ok(agentKey({ ...base, instructions: block }) !== agentKey({ ...base, instructions: '' }), 'agent key changes with the profile');
console.log(bad ? `${bad} failed` : 'profile: all checks passed');
process.exit(bad ? 1 : 0);
