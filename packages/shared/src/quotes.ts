// A quote travels as plain markdown at the head of the message, so the agent reads it and old threads keep it.
export interface Quote {
  text: string;
  /** Where it came from: a document title, or nothing for the chat. */
  from?: string;
}

const block = (quote: Quote) =>
  `${quote.from ? `**From “${quote.from}”**\n` : ''}${quote.text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')}`;

/** The message as sent: each quote as a markdown blockquote ahead of the question. */
export const withQuotes = (question: string, qs: Quote[]) => (qs.length ? `${qs.map(block).join('\n\n')}\n\n${question}` : question);

/** Split a sent message back into its leading quotes and the question, for display. */
export function splitQuotes(message: string): { quotes: Quote[]; question: string } {
  const out: Quote[] = [];
  let rest = message;
  const re = /^(?:\*\*From “(.+?)”\*\*\n)?((?:>[^\n]*(?:\n|$))+)(?:\n+|$)/;
  for (let match = re.exec(rest); match; match = re.exec(rest)) {
    out.push({
      from: match[1],
      text: match[2]
        .split('\n')
        .map((line) => line.replace(/^> ?/, ''))
        .join('\n')
        .trim()
    });
    rest = rest.slice(match[0].length);
  }

  return { quotes: out, question: rest };
}
