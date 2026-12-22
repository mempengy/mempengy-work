import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings } from '../src/main/settings';
import { profileBlock } from '../src/main/instructions';
import { agentKey } from '../src/main/agent/agent-key';

let bad = 0;
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)));
const cipher = { available: () => false, encrypt: (s: string) => s, decrypt: (s: string) => s };
const dir = mkdtempSync(join(tmpdir(), 'profile-'));
const s = new Settings(dir, cipher);
ok(s.profile.personaName === 'Pengy' && s.profile.tone === '' && s.profile.userName === '', 'defaults');
s.setProfile({ personaName: '  Nova ', tone: ' warm ', userName: ' Sam ' });
ok(s.profile.personaName === 'Nova' && s.profile.tone === 'warm' && s.profile.userName === 'Sam', 'values trimmed');
s.setProfile({ tone: 'dry' });
ok(s.profile.personaName === 'Nova' && s.profile.tone === 'dry', 'patch keeps other fields');
ok(new Settings(dir, cipher).profile.personaName === 'Nova', 'persisted');
s.setProfile({ personaName: '   ' });
ok(s.profile.personaName === 'Pengy', 'blank name resets');
let threw = false;
try {
  s.setProfile({ tone: 'x'.repeat(501) });
} catch {
  threw = true;
}

ok(threw && s.profile.tone === 'dry', 'over-long tone rejected');
ok(profileBlock({ personaName: 'Pengy', tone: '', userName: '' }) === '', 'defaults add nothing to the prompt');
const b = profileBlock({ personaName: 'Nova', tone: 'warm', userName: 'Sam' });
ok(b.includes('Nova') && b.includes('warm') && b.includes('Sam') && b.startsWith('<persona>'), 'block carries all three');
const base = {
  workspace: null,
  model: 'm',
  variant: '',
  contextLimit: 1,
  permission: 'ask',
  sandbox: { enabled: true, network: false },
  externalTools: [],
  skillSources: []
} as any;
ok(agentKey({ ...base, instructions: b }) !== agentKey({ ...base, instructions: '' }), 'agent key changes with the profile');
console.log(bad ? `${bad} failed` : 'profile: all checks passed');
process.exit(bad ? 1 : 0);
