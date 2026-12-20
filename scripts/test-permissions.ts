import { interruptFor } from '../src/main/agent/permissions'
let bad = 0
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)))
ok(Object.keys(interruptFor('ask')).sort().join() === 'bash,bash_start,edit_file,edit_pptx,memory_save,write_docx,write_file,write_pptx,write_xlsx', 'ask: commands, file changes and saving to memory wait')
ok(Object.keys(interruptFor('edits')).join() === 'bash,bash_start,memory_save', 'edits: only commands and saving to memory wait')
ok(Object.keys(interruptFor('auto')).length === 0, 'auto: nothing waits')
console.log(bad ? `${bad} failed` : 'permissions: all checks passed')
process.exit(bad ? 1 : 0)
