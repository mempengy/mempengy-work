// A quote travels as plain markdown at the head of the message, so the agent reads it and old threads keep it.
export interface Quote {
  text: string;
  /** Where it came from: a document title, or nothing for the chat. */
  from?: string;
}

const block = (q: Quote) =>
  `${q.from ? `**From “${q.from}”**\n` : ''}${q.text
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')}`;

/** The message as sent: each quote as a markdown blockquote ahead of the question. */
export const withQuotes = (question: string, qs: Quote[]) => (qs.length ? `${qs.map(block).join('\n\n')}\n\n${question}` : question);

/** Split a sent message back into its leading quotes and the question, for display. */
export function splitQuotes(message: string): { quotes: Quote[]; question: string } {
  const out: Quote[] = [];
  let rest = message;
  const re = /^(?:\*\*From “(.+?)”\*\*\n)?((?:>[^\n]*(?:\n|$))+)(?:\n+|$)/;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    out.push({
      from: m[1],
      text: m[2]
        .split('\n')
        .map((l) => l.replace(/^> ?/, ''))
        .join('\n')
        .trim()
    });
    rest = rest.slice(m[0].length);
  }

  return { quotes: out, question: rest };
}
