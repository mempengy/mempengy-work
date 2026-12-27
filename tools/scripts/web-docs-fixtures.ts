// What tools/scripts/test-web-docs.ts feeds the tools: a PDF, a deck, mock search providers and a scripted model.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import type { WebNet } from '@mempengy/features/web/server/tools';

export async function tinyPdf(text: string): Promise<Buffer> {
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${`BT /F1 18 Tf 20 100 Td (${text}) Tj ET`.length}>>\nstream\nBT /F1 18 Tf 20 100 Td (${text}) Tj ET\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
  ];
  let out = '%PDF-1.4\n';
  const off: number[] = [];
  objs.forEach((object, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(out);
}

export const deck = [
  { layout: 'title', title: 'Q3 Review', subtitle: 'Growth, risks and plan', notes: 'Welcome everyone' },
  { layout: 'section', title: 'Results', subtitle: 'What happened' },
  {
    layout: 'bullets',
    title: 'Revenue grew 18% on strong renewals',
    subtitle: 'Q3 vs Q2',
    bullets: ['Renewals up 22%', '  Enterprise led the gains', 'New logos flat'],
    notes: 'Mention the enterprise deal'
  },
  { layout: 'two_column', title: 'Wins and risks', leftTitle: 'Wins', left: ['Launch on time'], rightTitle: 'Risks', right: ['Hiring slower than plan'] },
  {
    layout: 'table',
    title: 'Regional split',
    rows: [
      ['Region', 'Revenue', 'Growth'],
      ['EMEA', '$4.2M', '12%'],
      ['APAC', '$3.1M', '24%']
    ]
  },
  {
    layout: 'chart',
    title: 'Monthly revenue',
    chart: { type: 'column', labels: ['Jul', 'Aug', 'Sep'], series: [{ name: 'Revenue', values: [2.1, 2.4, 2.8] }] }
  },
  { layout: 'chart', title: 'Mix', chart: { type: 'pie', labels: ['A', 'B'], series: [{ name: 'Share', values: [60, 40] }] } },
  { layout: 'image', title: 'Brand', image: 'logo.png', caption: 'Our mark' },
  { layout: 'quote', quote: 'Simple is hard.', attribution: 'A customer' },
  { layout: 'closing', title: 'Thank you', subtitle: 'Questions?' }
];

/** Brave, SearXNG, Tavily, Exa and DuckDuckGo, each checking what it was sent. */
export function searchProviderNet(ok: (isPassing: boolean, label: string) => void): WebNet {
  return {
    async get(url, opts) {
      if (url.startsWith('https://api.search.brave.com/')) {
        ok(opts.headers?.['X-Subscription-Token'] === 'brave-k', 'brave sends token header');

        return {
          status: 200,
          type: 'application/json',
          body: Buffer.from(JSON.stringify({ web: { results: [{ title: 'Brave Hit', url: 'https://brave.example/', description: '<b>fast</b>' }] } }))
        };
      }

      if (url.startsWith('https://searx.local/search')) {
        return {
          status: 200,
          type: 'application/json',
          body: Buffer.from(JSON.stringify({ results: [{ title: 'SearX Hit', url: 'https://searx.example/', content: 'private' }] }))
        };
      }

      if (url.startsWith('https://html.duckduckgo.com/')) {
        return { status: 200, type: 'text/html', body: Buffer.from('<div class="anomaly-modal">challenge</div>') };
      }

      return { status: 404, type: '', body: Buffer.alloc(0) };
    },
    async post(url, opts) {
      if (url === 'https://api.tavily.com/search') {
        const requestBody = JSON.parse(opts.body);
        ok(requestBody.api_key === 'tav-k', 'tavily sends api_key');

        return {
          status: 200,
          type: 'application/json',
          body: Buffer.from(JSON.stringify({ results: [{ title: 'Tavily Hit', url: 'https://tavily.example/', content: 'ai search' }] }))
        };
      }

      if (url === 'https://api.exa.ai/search') {
        ok(opts.headers?.['x-api-key'] === 'exa-k', 'exa sends x-api-key header');

        return {
          status: 200,
          type: 'application/json',
          body: Buffer.from(JSON.stringify({ results: [{ title: 'Exa Hit', url: 'https://exa.example/', text: 'neural hit' }] }))
        };
      }

      return { status: 404, type: '', body: Buffer.alloc(0) };
    }
  };
}

/** A model that delegates to the researcher once, and records the tools and system prompts it was given. */
export function researchSpy() {
  const prompts: string[] = [];
  const toolNames = new Set<string>();
  let step = 0;
  const subAgent = { tools: '' };

  class Spy extends BaseChatModel {
    _llmType() {
      return 's';
    }

    bindTools(tools: { name: string }[]) {
      tools.forEach((tool) => toolNames.add(tool.name));
      const bound = new Spy({});
      bound.bound = tools.map((tool) => tool.name);

      return bound;
    }

    bound: string[] = [];
    private reply(messages: BaseMessage[]) {
      const systemPrompt = messages
        .filter((message) => message._getType?.() === 'system')
        .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
        .join('\n');
      if (systemPrompt.includes('research assistant')) {
        subAgent.tools = this.bound.join(',');

        return new AIMessage({ content: 'Found: sources at https://example.com' });
      }

      prompts.push(systemPrompt);
      if (step++ === 0) {
        return new AIMessage({
          content: 'delegating',
          tool_calls: [{ id: 't1', name: 'task', args: { description: 'Find the capital of France', subagent_type: 'researcher' } }]
        });
      }

      return new AIMessage({ content: 'done' });
    }

    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
      return { generations: [{ message: this.reply(messages), text: '' }] };
    }

    async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
      const reply = this.reply(messages);
      yield new ChatGenerationChunk({
        text: String(reply.content),
        message: new AIMessageChunk({
          content: reply.content as string,
          tool_call_chunks: (reply.tool_calls ?? []).map((call, i) => ({
            name: call.name,
            args: JSON.stringify(call.args),
            id: call.id,
            index: i,
            type: 'tool_call_chunk' as const
          }))
        })
      });
    }
  }

  return { Spy, toolNames, prompts, subAgent };
}
