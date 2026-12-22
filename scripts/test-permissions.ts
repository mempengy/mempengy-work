import { interruptFor } from '../src/main/agent/permissions';

let bad = 0;
const ok = (isPassing: boolean, label: string) => (isPassing ? console.log('ok  ', label) : (bad++, console.log('FAIL', label)));
ok(
  Object.keys(interruptFor('ask')).sort().join() ===
    'bash,bash_start,edit_file,git_add,git_commit,git_switch,memory_save,multi_edit,propose_instructions,run_checks,spawn_worker,worker_discard,worker_merge,write_docx,write_file,write_xlsx',
  'ask: commands, file changes and saving to memory wait'
);
ok(
  Object.keys(interruptFor('edits')).sort().join() ===
    'bash,bash_start,edit_file,git_add,git_commit,git_switch,memory_save,multi_edit,propose_instructions,run_checks,spawn_worker,worker_discard,worker_merge,write_file',
  'edits: commands, memory, and edits to sensitive files wait'
);
ok(Object.keys(interruptFor('auto')).length === 0, 'auto: nothing waits');
console.log(bad ? `${bad} failed` : 'permissions: all checks passed');
process.exit(bad ? 1 : 0);
