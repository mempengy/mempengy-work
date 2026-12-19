import { interruptFor } from '../src/main/agent/service'
let bad = 0
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)))
ok(Object.keys(interruptFor('ask')).sort().join() === 'edit_file,execute,write_file', 'ask: commands and file changes wait')
ok(Object.keys(interruptFor('edits')).join() === 'execute', 'edits: only commands wait')
ok(Object.keys(interruptFor('auto')).length === 0, 'auto: nothing waits')
console.log(bad ? `${bad} failed` : 'permissions: all checks passed')
process.exit(bad ? 1 : 0)
