/** How an approval card puts a waiting tool call to the person: the question, what would happen and the words on the buttons. */
import { effectOf } from '../../../../shared/policy';
import { isRecord } from '../../../../shared/guards';
import { copy } from '../../../../themes/active';

export type Preview =
  | { kind: 'command' }
  | { kind: 'text'; text: string }
  | { kind: 'changes'; changes: { before: string; after: string; isEverywhere: boolean }[] }
  | { kind: 'sheets'; sheets: { name: string; rows: string[][]; rowCount: number }[] }
  | { kind: 'fields'; fields: { label: string; value: string }[] }
  /** What a preview fetched and holds, read from the app and not from the call. */
  | { kind: 'staged'; source: 'plugin' | 'skill'; key: string; fingerprint: string };

export interface RequestWords {
  title: string;
  /** The full path of the file a call would write. */
  location?: string;
  hint?: string;
  approve: string;
  deny: string;
  /** The edit button sits on the card, not only in the menu. */
  hasVisibleEdit?: boolean;
  preview: Preview;
}

type Args = Record<string, unknown>;
type Describe = (args: Args, personaName: string) => RequestWords;

export const SHEET_PREVIEW_ROWS = 8;

/** The calls whose edit box holds one piece of text, and the argument it is. */
const EDITABLE_ARGUMENT: Record<string, string> = { memory_save: 'note', propose_instructions: 'note' };

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const fileNameOf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

const humanizeName = (name: string) => {
  const spaced = name.replace(/[_-]+/g, ' ').trim();

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** Markdown read as plain text. Links and pictures stay written out, so nothing is loaded and no address is hidden. */
const plainText = (markdown: string) => markdown.replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1');

function fieldsOf(args: Args): Preview {
  const fields = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => ({ label: humanizeName(key), value: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }));

  return { kind: 'fields', fields };
}

function sheetsOf(args: Args): Preview {
  const sheets = (Array.isArray(args.sheets) ? args.sheets : []).filter(isRecord).map((sheet) => {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];

    return {
      name: textOf(sheet.name),
      rows: rows.slice(0, SHEET_PREVIEW_ROWS).map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : [])),
      rowCount: rows.length
    };
  });

  return { kind: 'sheets', sheets };
}

function changesOf(edits: unknown[]): Preview {
  const changes = edits
    .filter(isRecord)
    .map((edit) => ({ before: textOf(edit.old_string), after: textOf(edit.new_string), isEverywhere: edit.replace_all === true }));

  return { kind: 'changes', changes };
}

function saveWords(path: string, preview: Preview): RequestWords {
  return {
    title: copy.chat.approval.saveTitle(fileNameOf(path)),
    location: path === fileNameOf(path) ? undefined : path,
    hint: copy.chat.approval.replaces,
    approve: copy.chat.approval.saveApprove,
    deny: copy.chat.approval.notNow,
    preview
  };
}

function changeWords(path: string, edits: unknown[]): RequestWords {
  return {
    title: copy.chat.approval.changeTitle(fileNameOf(path)),
    location: path,
    approve: copy.chat.approval.changeApprove,
    deny: copy.chat.approval.notNow,
    preview: changesOf(edits)
  };
}

function commandWords(title: string): RequestWords {
  return { title, approve: copy.chat.approval.commandApprove, deny: copy.chat.approval.notNow, preview: { kind: 'command' } };
}

/** A question about one named thing, with nothing more to show. */
function namedWords(title: string, approve: string, hint?: string, text?: string): RequestWords {
  return { title, approve, hint, deny: copy.chat.approval.notNow, preview: text ? { kind: 'text', text } : { kind: 'fields', fields: [] } };
}

function stagedWords(source: 'plugin' | 'skill', title: string, args: Args): RequestWords {
  return {
    title,
    hint: copy.chat.approval.installHint,
    approve: copy.chat.approval.installApprove,
    deny: copy.chat.approval.notNow,
    preview: { kind: 'staged', source, key: textOf(args.key), fingerprint: textOf(args.fingerprint) }
  };
}

function turnWords(name: string, isOn: boolean): RequestWords {
  return namedWords(copy.chat.approval.turnTitle(name, isOn), copy.chat.approval.turnApprove(isOn));
}

/** Changes to skills, plugins, marketplaces and connectors. */
const SETTINGS_DESCRIPTIONS: Record<string, Describe> = {
  skill_create: (args) => {
    const { approval } = copy.chat;
    const hint = args.scope === 'project' ? approval.skillForProject : approval.skillForAll;

    return namedWords(approval.skillTitle(textOf(args.name)), approval.skillApprove, hint, `${textOf(args.description)}\n\n${textOf(args.body)}`);
  },
  skill_install: (args) => stagedWords('skill', copy.chat.approval.skillInstallTitle, args),
  skill_set: (args) => turnWords(textOf(args.id), args.enabled === true),
  skill_remove: (args) =>
    namedWords(copy.chat.approval.skillRemoveTitle(textOf(args.id)), copy.chat.approval.deleteApprove, copy.chat.approval.skillRemoveHint),
  plugin_add: (args) => stagedWords('plugin', copy.chat.approval.pluginTitle(textOf(args.key).split('@')[0]), args),
  plugin_set: (args) => turnWords(textOf(args.key), args.enabled === true),
  plugin_remove: (args) =>
    namedWords(copy.chat.approval.pluginRemoveTitle(textOf(args.key)), copy.chat.approval.removeApprove, copy.chat.approval.pluginRemoveHint),
  marketplace_add: (args) =>
    namedWords(copy.chat.approval.marketplaceTitle, copy.chat.approval.marketplaceApprove, copy.chat.approval.installHint, textOf(args.source)),
  marketplace_refresh: (args) => namedWords(copy.chat.approval.marketplaceRefreshTitle(textOf(args.name)), copy.chat.approval.marketplaceRefreshApprove),
  marketplace_remove: (args) => namedWords(copy.chat.approval.marketplaceRemoveTitle(textOf(args.name)), copy.chat.approval.removeApprove),
  connector_add: (args) => {
    const { approval } = copy.chat;
    const hint = /^https?:\/\//.test(textOf(args.target).trim()) ? approval.connectorReaches : approval.connectorRuns;

    return namedWords(approval.connectorTitle(textOf(args.name)), approval.connectorApprove, hint, textOf(args.target));
  },
  connector_remove: (args) => namedWords(copy.chat.approval.connectorRemoveTitle(textOf(args.name)), copy.chat.approval.removeApprove)
};

const DESCRIPTIONS: Record<string, Describe> = {
  ...SETTINGS_DESCRIPTIONS,
  memory_save: (args) => ({
    title: copy.chat.approval.memoryTitle,
    hint: copy.chat.approval.memoryHint,
    approve: copy.chat.approval.memoryApprove,
    deny: copy.chat.approval.memoryDeny,
    hasVisibleEdit: true,
    preview: { kind: 'text', text: textOf(args.note) }
  }),
  propose_instructions: (args) => ({
    title: copy.chat.approval.instructionsTitle,
    hint: copy.chat.approval.instructionsHint,
    approve: copy.chat.approval.instructionsApprove,
    deny: copy.chat.approval.instructionsDeny,
    hasVisibleEdit: true,
    preview: { kind: 'text', text: textOf(args.note) }
  }),
  write_docx: (args) => saveWords(textOf(args.path), { kind: 'text', text: plainText(textOf(args.markdown)) }),
  write_xlsx: (args) => saveWords(textOf(args.path), sheetsOf(args)),
  write_file: (args) => saveWords(textOf(args.file_path), { kind: 'text', text: textOf(args.content) }),
  edit_file: (args) => changeWords(textOf(args.file_path), [args]),
  multi_edit: (args) => changeWords(textOf(args.path), Array.isArray(args.edits) ? args.edits : []),
  bash: () => commandWords(copy.chat.approval.commandTitle),
  execute: () => commandWords(copy.chat.approval.commandTitle),
  bash_start: (args) => ({
    ...commandWords(copy.chat.approval.backgroundTitle),
    ...(args.listen === true && args.network !== true && args.unsandboxed !== true ? { hint: copy.chat.approval.listenHint } : {})
  })
};

/** A call with no words of its own: a connector's tool, another app, or one of the less common tools. */
function describeOther(name: string, args: Args, personaName: string): RequestWords {
  const isExternal = effectOf(name) === 'external';
  const action = humanizeName(name);
  const words = { approve: copy.chat.approval.allow, deny: copy.chat.approval.deny, preview: fieldsOf(args) };

  if (name.startsWith('computer_')) {
    const appName = humanizeName(textOf(args.app).split('.').pop() ?? '') || copy.chat.wants.anApp;
    const phrases: Record<string, (app: string) => string> = copy.chat.wants.app;
    const phrase = name === 'computer_list' ? copy.chat.wants.seeApps : (phrases[name] ?? copy.chat.wants.app.other)(appName);

    return { ...words, title: copy.chat.approval.appTitle(personaName, phrase) };
  }

  return { ...words, title: copy.chat.approval.externalTitle(action), ...(isExternal ? { hint: copy.chat.approval.externalHint } : {}) };
}

export function describeRequest(name: string, args: Args, personaName: string): RequestWords {
  const describe = Object.hasOwn(DESCRIPTIONS, name) ? DESCRIPTIONS[name] : undefined;

  return describe ? describe(args, personaName) : describeOther(name, args, personaName);
}

/** What the edit box starts with: the command or the note itself, else all the arguments as JSON. */
export function editableText(name: string, args: Args): string {
  const key = typeof args.command === 'string' ? 'command' : EDITABLE_ARGUMENT[name];

  return key ? textOf(args[key]) : JSON.stringify(args, null, 2);
}

/** The arguments as the person changed them, or null when the text cannot be used. */
export function editedArgs(name: string, args: Args, draft: string): Args | null {
  const key = typeof args.command === 'string' ? 'command' : EDITABLE_ARGUMENT[name];
  if (key) {
    return draft.trim() ? { ...args, [key]: draft } : null;
  }

  try {
    const parsed: unknown = JSON.parse(draft);

    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
