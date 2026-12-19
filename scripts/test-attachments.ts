import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttachmentStore } from '../src/main/attachments'
import { classify } from '../src/shared/attachments'
let bad = 0
const ok = (c: boolean, m: string) => (c ? console.log('ok  ', m) : (bad++, console.log('FAIL', m)))
const throws = (f: () => unknown) => { try { f(); return false } catch { return true } }
const dir = mkdtempSync(join(tmpdir(), 'att-'))
const st = new AttachmentStore(dir)
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])
const txt = new TextEncoder().encode('# Notes\nhello')

const i = st.add('shot.png', 'image/png', png)
const t = st.add('notes.md', '', txt)
ok(i.kind === 'image' && t.kind === 'text', 'kinds')
ok(st.dataUrl(i.id)!.startsWith('data:image/png;base64,'), 'image data url')
ok(readdirSync(dir).length === 4, 'bytes and metadata kept in the store folder')
ok(throws(() => st.add('a.bin', 'application/octet-stream', Uint8Array.from([1, 0, 2]))), 'binary refused')
ok(throws(() => st.add('big.txt', 'text/plain', new Uint8Array(300 * 1024).fill(65))), 'large text refused')
ok(classify('x.JPG', '', 10, new Uint8Array(0)).ok === true, 'image by extension')
ok(st.get('../../etc/passwd') === undefined && st.dataUrl('nope') === undefined, 'ids are validated')
ok(st.resolve([{ ...i, kind: 'text' }, { id: 'zzz', name: 'x', kind: 'text', mime: '', size: 1 }]).length === 1 && st.resolve([{ ...i, kind: 'text' }])[0].kind === 'image', 'resolve trusts stored metadata, drops unknown ids')
ok(st.content('hi', []) === 'hi', 'no attachments stays a string')
const c = st.content('what is this?', [t, i]) as any[]
ok(c[0].text === 'what is this?' && c[1].text.includes('<attached_file name="notes.md">') && c[1].text.includes('hello') && c[2].type === 'image_url', 'content order: question, text file, picture')
const only = st.content('', [t]) as any[]
ok(only.length === 1 && only[0].text.includes('hello'), 'attachment-only message')
st.remove(i.id)
ok(st.get(i.id) === undefined, 'remove')
console.log(bad ? `${bad} failed` : 'attachments: all checks passed')
process.exit(bad ? 1 : 0)
