/** Writing @Name in a draft or a comment: finding the word being typed, completing it, and finding who a text names. */

/** The word after an @ at the end of the draft, or null when the draft does not end in one. */
export function mentionQuery(draft: string): string | null {
  const match = /(?:^|\s)@([A-Za-z0-9_-]*)$/.exec(draft);

  return match ? match[1] : null;
}

/** Replaces the @ word at the end of the draft with @Name and a space. */
export function applyMention(draft: string, name: string): string {
  return draft.replace(/@([A-Za-z0-9_-]*)$/, `@${name} `);
}

/** The members a message names with @, by name in any case. A name inside a longer one that was written is not named. */
export function mentionedMembers<Member extends { name: string }>(text: string, members: Member[]): Member[] {
  let rest = text;
  const named = new Set<Member>();
  for (const member of [...members].sort((left, right) => right.name.length - left.name.length)) {
    const name = member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(^|[^\\w-])@${name}(?![\\w-])`, 'gi');
    const left = rest.replace(pattern, '$1');
    if (left !== rest) {
      named.add(member);
      rest = left;
    }
  }

  return members.filter((member) => named.has(member));
}
