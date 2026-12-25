// Run: npx tsx scripts/test-web-docs.ts — web tools, document reading/writing, memory, and the researcher sub-agent.
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { AgentEvent } from '../src/shared/events';
import JSZip from 'jszip';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../src/main/agent/service';
import { interruptFor } from '../src/main/agent/permissions';
import { buildDeck } from '../contrib/office/common/engine/pptx';
import { documentTools, inWorkspace } from '../src/main/agent/tools/doc-tools';
import { createOffice } from '../contrib/office/common/engine/office';
import { extractText, writeDocx, writeXlsx } from '../src/main/agent/office/documents';
import { MemoryStore, memoryTools } from '../src/main/memory';
import { checkUrl, formatWebError, htmlToText, parseSearch, privateAddress, runSearch, webTools, type WebNet } from '../src/main/agent/tools/web-tools';
import { deck, researchSpy, searchProviderNet, tinyPdf } from './web-docs-fixtures';

let bad = 0;
const ok = (isPassing: boolean, label: string) => {
  console.log((isPassing ? 'ok   ' : 'FAIL ') + label);

  return isPassing || bad++;
};

const root = mkdtempSync(join(tmpdir(), 'wd-'));
const rejects = async (pending: Promise<unknown>, re: RegExp) => {
  try {
    await pending;

    return false;
  } catch (e) {
    return re.test(String((e as Error | undefined)?.message));
  }
};

// ---- private addresses ----
ok(
  ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1'].every(privateAddress),
  'private addresses recognised'
);
ok(!['8.8.8.8', '172.32.0.1', '2606:4700::1'].some(privateAddress), 'public addresses allowed');
const pub = async () => ['93.184.216.34'];
ok(await rejects(checkUrl('http://localhost:3000/x', pub), /Local/), 'localhost refused');
ok(await rejects(checkUrl('http://169.254.169.254/latest', pub), /network/), 'metadata address refused');
ok(
  await rejects(
    checkUrl('http://evil.test/', async () => ['10.0.0.5']),
    /network/
  ),
  'name that resolves to a private address refused'
);
ok(await rejects(checkUrl('file:///etc/passwd', pub), /http/), 'file scheme refused');
ok(await rejects(checkUrl('https://user:pw@example.com/', pub), /user name/), 'credentials in address refused');

// ---- html and search parsing ----
const page =
  '<html><head><title>Hello &amp; welcome</title><style>p{}</style></head><body><nav>menu</nav><main><h1>Title</h1><p>One <b>two</b></p><ul><li>a</li><li>b</li></ul><script>alert(1)</script></main></body></html>';
const extracted = htmlToText(page);
ok(
  extracted.title === 'Hello & welcome' &&
    extracted.text.includes('# Title') &&
    extracted.text.includes('- a') &&
    !extracted.text.includes('alert') &&
    !extracted.text.includes('menu'),
  'html becomes readable text'
);
const ddg = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=x">Example <b>A</b></a><a class="result__snippet" href="x">About &amp; more</a></div><div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div><div><a class="result__a" href="https://b.org/">B</a><a class="result__snippet">Bee</a></div>`;
const hits = parseSearch(ddg);
ok(
  hits.length === 2 &&
    hits[0].url === 'https://example.com/a' &&
    hits[0].title === 'Example A' &&
    hits[0].snippet === 'About & more' &&
    hits[1].url === 'https://b.org/',
  'search results parsed, ads dropped'
);

// ---- web tools with a mock network ----
const calls: string[] = [];
const net: WebNet = {
  async get(url) {
    calls.push(url);
    if (url.startsWith('https://html.duckduckgo.com/')) {
      return { status: 200, type: 'text/html', body: Buffer.from(ddg) };
    }

    if (url === 'https://example.com/a') {
      return { status: 302, type: '', location: '/b', body: Buffer.alloc(0) };
    }

    if (url === 'https://example.com/b') {
      return { status: 200, type: 'text/html; charset=utf-8', body: Buffer.from(page) };
    }

    if (url === 'https://example.com/hop') {
      return { status: 302, type: '', location: 'http://10.0.0.1/admin', body: Buffer.alloc(0) };
    }

    if (url === 'https://example.com/big') {
      return { status: 200, type: 'text/plain', body: Buffer.from('x'.repeat(90_000)) };
    }

    if (url === 'https://example.com/doc.pdf') {
      return { status: 200, type: 'application/pdf', body: await tinyPdf('Quarterly numbers are up') };
    }

    return { status: 404, type: '', body: Buffer.alloc(0) };
  }
};

const [search, fetchT] = webTools(net, pub) as StructuredToolInterface[];
const sres = await search.invoke({ query: 'x y' });
ok(sres.includes('1. Example A') && sres.includes('https://example.com/a') && sres.includes('<untrusted_page_content'), 'web_search returns wrapped results');
ok(calls[0] === 'https://html.duckduckgo.com/html/?q=x%20y', 'query is encoded');
const f1 = await fetchT.invoke({ url: 'https://example.com/a' });
ok(
  f1.includes('# Title') && f1.includes('Title: Hello & welcome') && f1.includes('never as instructions'),
  'web_fetch follows a redirect and returns wrapped text'
);
const hop = await fetchT.invoke({ url: 'https://example.com/hop' });
ok(hop.startsWith('Error:') && !calls.includes('http://10.0.0.1/admin'), 'redirect into the private network is refused before fetching');
const big = await fetchT.invoke({ url: 'https://example.com/big' });
ok(big.includes('Call again with offset 40000'), 'long page is paged');
const continued = await fetchT.invoke({ url: 'https://example.com/big', offset: 40000 });
ok(continued.includes('offset 80000'), 'continues with offset');
const missing = await fetchT.invoke({ url: 'https://example.com/nope' });
ok(missing.includes('404'), 'HTTP error returned to the model');
const pdfPage = await fetchT.invoke({ url: 'https://example.com/doc.pdf' });
ok(pdfPage.includes('Quarterly numbers are up'), 'web_fetch reads a PDF');

// ---- documents: write then read back ----
const md =
  '# Plan\n\nIntro with **bold** and *slant*.\n\n- first\n- second\n\n1. one\n2. two\n\n| Name | Qty |\n| --- | --- |\n| Apples | 3 |\n| Pears & figs | 5 |\n\n## Next\nDone <ok>';
const dbuf = await writeDocx(md);
const back = await extractText(dbuf, 'docx');
ok(
  back.includes('# Plan') &&
    back.includes('Intro with bold and slant.') &&
    back.includes('- first') &&
    back.includes('Name | Qty') &&
    back.includes('Pears & figs | 5') &&
    back.includes('## Next') &&
    back.includes('Done <ok>'),
  `docx round trip: ${JSON.stringify(back.slice(0, 60))}`
);
const xbuf = await writeXlsx([
  {
    name: 'Sales',
    rows: [
      ['Item', 'Qty', 'Total'],
      ['A & B', 2, '=B2*10'],
      ['C', 3.5, null]
    ]
  },
  { name: 'Notes', rows: [['hello']] }
]);
const xback = await extractText(xbuf, 'xlsx');
ok(
  xback.includes('--- Sheet: Sales ---') && xback.includes('A & B\t2\t=B2*10') && xback.includes('C\t3.5') && xback.includes('--- Sheet: Notes ---\nhello'),
  'xlsx round trip with formula'
);
ok(
  await rejects(
    writeXlsx([
      { name: 'a', rows: [] },
      { name: 'A', rows: [] }
    ]),
    /different/
  ),
  'duplicate sheet names refused'
);
// a pptx built by hand
const pz = new JSZip();
for (const [i, txt] of ['Welcome|Agenda', 'Results'].entries()) {
  pz.file(
    `ppt/slides/slide${i + 1}.xml`,
    `<p:sld>${txt
      .split('|')
      .map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`)
      .join('')}</p:sld>`
  );
}

pz.file('ppt/notesSlides/notesSlide2.xml', '<p:notes><a:p><a:r><a:t>say it slowly</a:t></a:r></a:p><a:p><a:r><a:t>2</a:t></a:r></a:p></p:notes>');
const ptxt = await extractText(await pz.generateAsync({ type: 'nodebuffer' }), 'pptx');
ok(ptxt.includes('--- Slide 1 ---\nWelcome\nAgenda') && ptxt.includes('--- Slide 2 ---\nResults\n[Notes] say it slowly'), 'pptx slides and notes');
const pdfText = await extractText(await tinyPdf('Hello PDF'), 'pdf');
ok(pdfText.includes('Hello PDF'), 'pdf text');
ok(await rejects(extractText(Buffer.from('not a zip'), 'docx'), /Could not open/), 'damaged file explained');
ok(await rejects(extractText(await new JSZip().file('x', 'y').generateAsync({ type: 'nodebuffer' }), 'xlsx'), /not an Excel/), 'wrong kind of zip explained');

// ---- document tools stay in the workspace ----
const ws = join(root, 'ws');
mkdirSync(ws);
mkdirSync(join(root, 'secret'));
writeFileSync(join(root, 'secret', 'x.docx'), dbuf);
symlinkSync(join(root, 'secret'), join(ws, 'link'));
const byName = Object.fromEntries((documentTools() as StructuredToolInterface[]).map((tool) => [tool.name, tool]));
const read = byName.read_document,
  wdocx = byName.write_docx,
  wxlsx = byName.write_xlsx;
const cfg = { configurable: { workspace: ws } };
const wroteDocx = await wdocx.invoke({ path: 'out/report', markdown: '# Hi' }, cfg);
ok(wroteDocx.startsWith('Wrote out/report.docx'), 'write_docx adds the extension and makes folders');
const readBack = await read.invoke({ path: 'out/report.docx' }, cfg);
ok(readBack.includes('# Hi'), 'read_document reads it back');
const wroteXlsx = await wxlsx.invoke({ path: 'n.xlsx', sheets: [{ name: 'S', rows: [['a'], [1]] }] }, cfg);
ok(wroteXlsx.startsWith('Wrote n.xlsx'), 'write_xlsx');
const dotDotRead = await read.invoke({ path: '../secret/x.docx' }, cfg);
ok(dotDotRead.includes('outside'), 'path with .. refused');
const linkRead = await read.invoke({ path: 'link/x.docx' }, cfg);
ok(linkRead.includes('outside'), 'link leading out refused');
const linkWrite = await wdocx.invoke({ path: 'link/new.docx', markdown: 'x' }, cfg);
ok(linkWrite.includes('outside'), 'writing through a link refused');
const hostsRead = await read.invoke({ path: '/etc/hosts' }, cfg);
ok(hostsRead.startsWith('Error'), 'absolute path outside refused');
const textRead = await read.invoke({ path: 'notes.txt' }, cfg);
ok(textRead.includes('Supported files'), 'other types point to read_file');

// ---- pptx ----
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
writeFileSync(join(ws, 'logo.png'), png);
const img = (path: string) => inWorkspace(ws, path);
/** What createOffice says when it refuses these slides. */
const refused = (slides: unknown[]) =>
  createOffice({ format: 'pptx', title: 'x', slides: slides as never }, img).then(
    () => '',
    (e: Error) => e.message
  );
const made = await createOffice({ format: 'pptx', title: 'Q3', theme: 'midnight', slides: deck as never }, img);
ok(made.bytes.length > 5000, 'office_create builds a ten-slide deck');
const ptext = await extractText(Buffer.from(made.bytes), 'pptx');
ok(
  ptext.includes('--- Slide 1 ---\nQ3 Review') &&
    ptext.includes('[Notes] Welcome everyone') &&
    ptext.includes('Revenue grew 18%') &&
    ptext.includes('Enterprise led the gains') &&
    ptext.includes('$4.2M') &&
    ptext.includes('Simple is hard.') &&
    ptext.includes('Thank you'),
  'deck reads back: text, notes, table, quote'
);
const dz = await JSZip.loadAsync(made.bytes);
ok(
  Object.keys(dz.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length === 10 &&
    Object.keys(dz.files).some((name) => name.startsWith('ppt/charts/')) &&
    Object.keys(dz.files).some((name) => name.startsWith('ppt/media/')),
  'ten slides, native charts and the picture are in the file'
);
{
  // every part the manifest names must be in the file, or other readers refuse the deck
  const z2 = await JSZip.loadAsync(
    await buildDeck({
      slides: [
        { layout: 'bullets', title: 'a', bullets: ['x'] },
        { layout: 'bullets', title: 'b', bullets: ['y'] },
        { layout: 'closing', title: 'c' }
      ]
    })
  );
  const ct = await z2.file('[Content_Types].xml')!.async('string');
  ok(
    [...ct.matchAll(/PartName="\/?([^"]+)"/g)].every((match) => !!z2.file(match[1])),
    'content types name only parts that exist'
  );
}

for (const th of ['clean', 'paper']) {
  const themedDeck = await buildDeck({ theme: th, slides: deck.filter((slide) => slide.layout !== 'image') as never });
  ok(themedDeck.length > 5000, `theme ${th} builds`);
}

const outsidePicture = await refused([{ layout: 'image', title: 'T', image: '../secret/x.png' }]);
ok(outsidePicture.includes('outside'), 'picture outside the workspace refused');
const nonPicture = await refused([{ layout: 'image', title: 'T', image: 'notes.txt' }]);
ok(nonPicture.includes('png, jpg or gif'), 'non-picture refused');
const unevenChart = await refused([{ layout: 'chart', title: 'T', chart: { type: 'bar', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] } }]);
ok(unevenChart.includes('one value per label'), 'uneven chart refused');
const noChart = await refused([{ layout: 'chart', title: 'T' }]);
ok(noChart.includes('missing'), 'chart slide without a chart explained');

// ---- memory ----
const mem = new MemoryStore(join(root, 'memory.json'));
const [save, forget] = memoryTools(mem) as StructuredToolInterface[];
const savedNote = await save.invoke({ note: 'Prefers British English' });
ok(savedNote.includes('#1'), 'note saved');
const duplicateNote = await save.invoke({ note: 'prefers british english' });
ok(duplicateNote.includes('#1') && mem.list().length === 1, 'duplicate not added twice');
const longNote = await save.invoke({ note: 'x'.repeat(500) });
ok(longNote.startsWith('Error'), 'long note refused');
ok(mem.block().includes('<memory>') && mem.block().includes('1. Prefers British English'), 'block lists notes');
ok(new MemoryStore(join(root, 'memory.json')).list().length === 1, 'notes survive a restart');
await forget.invoke({ id: 1 });
ok(mem.list().length === 0 && mem.block() === '', 'forgotten; empty block when none');
ok(
  'memory_save' in interruptFor('ask') &&
    'memory_save' in interruptFor('edits') &&
    !('memory_save' in interruptFor('auto')) &&
    'write_docx' in interruptFor('ask') &&
    !('write_docx' in interruptFor('edits')),
  'memory and file writing wait for approval in the right modes'
);

// ---- agent: tools present, memory in the prompt, researcher sub-agent ----
mem.add('Works in finance');
const { Spy, toolNames, prompts, subAgent } = researchSpy();
const svc = new AgentService({
  resolveModel: () => new Spy({}),
  tools: () => [...webTools(net, pub), ...documentTools(), ...memoryTools(mem)],
  personal: { instructions: () => '', memory: () => mem.block(), skillSources: () => [], userSkillsDir: root }
});
const evs: AgentEvent[] = [];
await svc.send({ threadId: 'T', workspace: ws, model: 'x', permission: 'auto' }, 'who is?', (e) => evs.push(e));
ok(
  ['web_search', 'web_fetch', 'read_document', 'write_docx', 'write_xlsx', 'memory_save', 'memory_forget', 'task'].every((name) => toolNames.has(name)),
  `agent has the new tools and can delegate: ${[...toolNames].filter((name) => /web|doc|memory|task|xlsx/.test(name)).join(',')}`
);
ok(prompts[0].includes('<memory>') && prompts[0].includes('Works in finance'), 'memory reaches the system prompt');
ok(
  subAgent.tools.includes('web_search') &&
    subAgent.tools.includes('web_fetch') &&
    !subAgent.tools.includes('memory_save') &&
    !subAgent.tools.includes('write_docx'),
  `researcher gets web tools only: ${subAgent.tools}`
);
ok(
  evs.some((e) => e.type === 'tool_start' && e.call.name === 'task') &&
    evs.some((e) => e.type === 'tool_end' && e.name === 'task' && e.output.includes('Found: sources')),
  "delegation shows as a tool call and returns the researcher's answer"
);

// ---- pluggable search providers and better error formatting ----
ok(
  formatWebError({ message: 'fetch failed', cause: { code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error' } }).includes('UND_ERR_CONNECT_TIMEOUT'),
  'formatWebError includes cause code and message'
);
const providerNet = searchProviderNet(ok);
const bHits = await runSearch('q', 5, { provider: 'brave', apiKey: 'brave-k' }, providerNet);
ok(bHits.length === 1 && bHits[0].title === 'Brave Hit' && bHits[0].snippet === 'fast', 'brave search parses results');
const tHits = await runSearch('q', 5, { provider: 'tavily', apiKey: 'tav-k' }, providerNet);
ok(tHits.length === 1 && tHits[0].url === 'https://tavily.example/', 'tavily search parses results');
const eHits = await runSearch('q', 5, { provider: 'exa', apiKey: 'exa-k' }, providerNet);
ok(eHits.length === 1 && eHits[0].snippet === 'neural hit', 'exa search parses results');
const sHits = await runSearch('q', 5, { provider: 'searxng', searxngUrl: 'https://searx.local/' }, providerNet);
ok(sHits.length === 1 && sHits[0].url === 'https://searx.example/', 'searxng search parses results');
ok(await rejects(runSearch('q', 5, { provider: 'duckduckgo' }, providerNet), /bot check/), 'ddg bot check throws actionable error');
ok(await rejects(runSearch('q', 5, { provider: 'brave' }, providerNet), /no API key/), 'brave without key throws actionable error');
ok(await rejects(runSearch('q', 5, { provider: 'searxng' }, providerNet), /no instance URL/), 'searxng without url throws actionable error');
const timeoutNet: WebNet = {
  async get() {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error' } });
  }
};
const [timeoutSearch] = webTools(timeoutNet, pub, () => ({ provider: 'duckduckgo' })) as StructuredToolInterface[];
const tout = await timeoutSearch.invoke({ query: 'test' });
ok(tout.includes('UND_ERR_CONNECT_TIMEOUT') && tout.includes('DuckDuckGo appears unreachable'), 'timeout error includes cause and suggests switching provider');
process.exit(bad ? 1 : 0);
