import { FileText, Globe, Monitor, SquareTerminal, Users, Wrench } from 'lucide-preact';
import { isFileEdit, isShellTool } from '@/tool-kinds';
import { featureToolWords } from '@/contrib-host/registry';
import { copy } from '../../../../themes/active';

/** How a tool call reads: its icon, its words, and what went in. */

// ---------- tool presentation ----------
export const base = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

export const host = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

/** A readable name from a bundle id: com.apple.TextEdit is TextEdit. */
export const appName = (bundleId: string) => humanize(bundleId.split('.').pop() ?? bundleId);

/** A title in quotes, or what the thing is while its title is not known. */
const quoteOr = (title: string, unnamed: string) => (title ? `“${title}”` : unnamed);

/** The part of a document an expert keeps to itself while it edits: "heading:Scope" is “Scope”. Ids and cell ranges say nothing to the user. */
function claimedPart(part: string): string | undefined {
  const [, kind, name] = /^(\w+):?(.*)$/s.exec(part.trim()) ?? [];
  if (kind === 'heading' && name) {
    return `“${name.trim()}”`;
  }

  if (kind === 'slide' && name) {
    return copy.chat.tools.artifact_claim.slide(name.trim());
  }

  return kind === 'page' ? copy.chat.tools.artifact_claim.page : undefined;
}

/** [done, while running] wording per tool. {x} is a short, human subject (a file, a site, a title) when the call has one. */
export const WORDS: Record<string, [string, string, ((arg: (key: string) => string) => string)?]> = {
  extensions_list: [copy.chat.tools.extensions_list.done, copy.chat.tools.extensions_list.doing],
  skill_read: [copy.chat.tools.skill_read.done, copy.chat.tools.skill_read.doing],
  skill_preview: [copy.chat.tools.skill_preview.done, copy.chat.tools.skill_preview.doing],
  skill_create: [copy.chat.tools.skill_create.done, copy.chat.tools.skill_create.doing, (arg) => arg('name')],
  skill_install: [copy.chat.tools.skill_install.done, copy.chat.tools.skill_install.doing],
  skill_set: [copy.chat.tools.skill_set.done, copy.chat.tools.skill_set.doing],
  skill_remove: [copy.chat.tools.skill_remove.done, copy.chat.tools.skill_remove.doing],
  plugin_inspect: [copy.chat.tools.plugin_inspect.done, copy.chat.tools.plugin_inspect.doing, (arg) => arg('key').split('@')[0]],
  plugin_add: [copy.chat.tools.plugin_add.done, copy.chat.tools.plugin_add.doing, (arg) => arg('key').split('@')[0]],
  plugin_set: [copy.chat.tools.plugin_set.done, copy.chat.tools.plugin_set.doing, (arg) => arg('key').split('@')[0]],
  plugin_remove: [copy.chat.tools.plugin_remove.done, copy.chat.tools.plugin_remove.doing, (arg) => arg('key').split('@')[0]],
  marketplace_add: [copy.chat.tools.marketplace_add.done, copy.chat.tools.marketplace_add.doing],
  marketplace_refresh: [copy.chat.tools.marketplace_refresh.done, copy.chat.tools.marketplace_refresh.doing, (arg) => arg('name')],
  marketplace_remove: [copy.chat.tools.marketplace_remove.done, copy.chat.tools.marketplace_remove.doing, (arg) => arg('name')],
  connector_add: [copy.chat.tools.connector_add.done, copy.chat.tools.connector_add.doing, (arg) => arg('name')],
  connector_remove: [copy.chat.tools.connector_remove.done, copy.chat.tools.connector_remove.doing, (arg) => arg('name')],
  memory_save: [copy.chat.tools.memory_save.done, copy.chat.tools.memory_save.doing],
  write_docx: [copy.chat.tools.write_docx.done, copy.chat.tools.write_docx.doing, (arg) => base(arg('path'))],
  write_xlsx: [copy.chat.tools.write_xlsx.done, copy.chat.tools.write_xlsx.doing, (arg) => base(arg('path'))],
  bash: [copy.chat.tools.bash.done, copy.chat.tools.bash.doing],
  execute: [copy.chat.tools.execute.done, copy.chat.tools.execute.doing],
  read_file: [copy.chat.tools.read_file.done, copy.chat.tools.read_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  write_file: [copy.chat.tools.write_file.done, copy.chat.tools.write_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  edit_file: [copy.chat.tools.edit_file.done, copy.chat.tools.edit_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  multi_edit: [copy.chat.tools.edit_file.done, copy.chat.tools.edit_file.doing, (arg) => base(arg('path'))],
  delete: [copy.chat.tools.delete.done, copy.chat.tools.delete.doing, (arg) => base(arg('file_path') || arg('path'))],
  ls: [copy.chat.tools.ls.done, copy.chat.tools.ls.doing],
  glob: [copy.chat.tools.glob.done, copy.chat.tools.glob.doing],
  grep: [copy.chat.tools.grep.done, copy.chat.tools.grep.doing],
  task: [copy.chat.tools.task.done, copy.chat.tools.task.doing],
  use_tools: [copy.chat.tools.use_tools.done, copy.chat.tools.use_tools.doing],
  computer_request_access: [copy.chat.tools.computer_request_access.done, copy.chat.tools.computer_request_access.doing],
  computer_list: [copy.chat.tools.computer_list.done, copy.chat.tools.computer_list.doing],
  computer_open_app: [copy.chat.tools.computer_open_app.done, copy.chat.tools.computer_open_app.doing, (arg) => appName(arg('app'))],
  computer_look: [copy.chat.tools.computer_look.done, copy.chat.tools.computer_look.doing, (arg) => appName(arg('app'))],
  computer_zoom: [copy.chat.tools.computer_zoom.done, copy.chat.tools.computer_zoom.doing, (arg) => appName(arg('app'))],
  computer_click: [copy.chat.tools.computer_click.done, copy.chat.tools.computer_click.doing, (arg) => appName(arg('app'))],
  computer_drag: [copy.chat.tools.computer_drag.done, copy.chat.tools.computer_drag.doing, (arg) => appName(arg('app'))],
  computer_scroll: [copy.chat.tools.computer_scroll.done, copy.chat.tools.computer_scroll.doing, (arg) => appName(arg('app'))],
  computer_type: [copy.chat.tools.computer_type.done, copy.chat.tools.computer_type.doing, (arg) => appName(arg('app'))],
  computer_key: [copy.chat.tools.computer_key.done, copy.chat.tools.computer_key.doing, (arg) => appName(arg('app'))],
  computer_set_value: [copy.chat.tools.computer_set_value.done, copy.chat.tools.computer_set_value.doing, (arg) => appName(arg('app'))],
  computer_do: [copy.chat.tools.computer_do.done, copy.chat.tools.computer_do.doing, (arg) => appName(arg('app'))],
  computer_menu: [copy.chat.tools.computer_menu.done, copy.chat.tools.computer_menu.doing, (arg) => appName(arg('app'))],
  browser_navigate: [copy.chat.tools.browser_navigate.done, copy.chat.tools.browser_navigate.doing, (arg) => host(arg('url'))],
  browser_snapshot: [copy.chat.tools.browser_snapshot.done, copy.chat.tools.browser_snapshot.doing],
  browser_click: [copy.chat.tools.browser_click.done, copy.chat.tools.browser_click.doing],
  browser_type: [copy.chat.tools.browser_type.done, copy.chat.tools.browser_type.doing],
  browser_screenshot: [copy.chat.tools.browser_screenshot.done, copy.chat.tools.browser_screenshot.doing],
  browser_key: [copy.chat.tools.browser_key.done, copy.chat.tools.browser_key.doing],
  browser_select: [copy.chat.tools.browser_select.done, copy.chat.tools.browser_select.doing],
  browser_scroll: [copy.chat.tools.browser_scroll.done, copy.chat.tools.browser_scroll.doing],
  browser_back: [copy.chat.tools.browser_back.done, copy.chat.tools.browser_back.doing],
  browser_wait: [copy.chat.tools.browser_wait.done, copy.chat.tools.browser_wait.doing],
  browser_do: [copy.chat.tools.browser_do.done, copy.chat.tools.browser_do.doing],
  browser_extract_text: [copy.chat.tools.browser_extract_text.done, copy.chat.tools.browser_extract_text.doing],
  browser_open_tab: [copy.chat.tools.browser_open_tab.done, copy.chat.tools.browser_open_tab.doing],
  browser_list_tabs: [copy.chat.tools.browser_list_tabs.done, copy.chat.tools.browser_list_tabs.doing],
  browser_close_tab: [copy.chat.tools.browser_close_tab.done, copy.chat.tools.browser_close_tab.doing],
  browser_show: [copy.chat.tools.browser_show.done, copy.chat.tools.browser_show.doing],
  browser_hide: [copy.chat.tools.browser_hide.done, copy.chat.tools.browser_hide.doing],
  artifact_create: [
    copy.chat.tools.artifact_create.done,
    copy.chat.tools.artifact_create.doing,
    (arg) => quoteOr(arg('title'), copy.chat.tools.artifact_create.unnamed)
  ],
  flow_create: [copy.chat.tools.flow_create.done, copy.chat.tools.flow_create.doing, (arg) => arg('title')],
  flow_update: [copy.chat.tools.flow_update.done, copy.chat.tools.flow_update.doing],
  a2ui_create: [copy.chat.tools.a2ui_create.done, copy.chat.tools.a2ui_create.doing, (arg) => arg('title')],
  a2ui_update: [copy.chat.tools.a2ui_update.done, copy.chat.tools.a2ui_update.doing],
  show_image: [copy.chat.tools.show_image.done, copy.chat.tools.show_image.doing],
  show_frame: [copy.chat.tools.show_frame.done, copy.chat.tools.show_frame.doing, (arg) => quoteOr(arg('title'), copy.chat.tools.show_frame.unnamed)],
  html_create: [copy.chat.tools.html_create.done, copy.chat.tools.html_create.doing, (arg) => arg('title')],
  html_update: [copy.chat.tools.html_update.done, copy.chat.tools.html_update.doing],
  office_create: [
    copy.chat.tools.office_create.done,
    copy.chat.tools.office_create.doing,
    (arg) => quoteOr(arg('title'), copy.chat.tools.office_create.unnamed)
  ],
  office_outline: [copy.chat.tools.office_outline.done, copy.chat.tools.office_outline.doing],
  office_read: [copy.chat.tools.office_read.done, copy.chat.tools.office_read.doing],
  office_find: [copy.chat.tools.office_find.done, copy.chat.tools.office_find.doing],
  office_preview: [copy.chat.tools.office_preview.done, copy.chat.tools.office_preview.doing],
  office_replace: [copy.chat.tools.office_replace.done, copy.chat.tools.office_replace.doing],
  pptx_edit: [copy.chat.tools.pptx_edit.done, copy.chat.tools.pptx_edit.doing],
  pptx_replace_slide: [copy.chat.tools.pptx_replace_slide.done, copy.chat.tools.pptx_replace_slide.doing],
  xlsx_write: [copy.chat.tools.xlsx_write.done, copy.chat.tools.xlsx_write.doing],
  artifact_section: [
    copy.chat.tools.artifact_section.done,
    copy.chat.tools.artifact_section.doing,
    (arg) => quoteOr(arg('heading'), copy.chat.tools.artifact_section.unnamed)
  ],
  artifact_block: [copy.chat.tools.artifact_block.done, copy.chat.tools.artifact_block.doing],
  artifact_edit: [copy.chat.tools.artifact_edit.done, copy.chat.tools.artifact_edit.doing],
  artifact_rename: [copy.chat.tools.artifact_rename.done, copy.chat.tools.artifact_rename.doing],
  artifact_read: [copy.chat.tools.artifact_read.done, copy.chat.tools.artifact_read.doing],
  artifact_lint: [copy.chat.tools.artifact_lint.done, copy.chat.tools.artifact_lint.doing],
  artifact_list: [copy.chat.tools.artifact_list.done, copy.chat.tools.artifact_list.doing],
  read_document: [copy.chat.tools.read_document.done, copy.chat.tools.read_document.doing, (arg) => base(arg('path')) || copy.chat.tools.read_document.unnamed],
  search: [copy.chat.tools.search.done, copy.chat.tools.search.doing],
  find_files: [copy.chat.tools.find_files.done, copy.chat.tools.find_files.doing],
  ast_search: [copy.chat.tools.ast_search.done, copy.chat.tools.ast_search.doing],
  symbols: [copy.chat.tools.symbols.done, copy.chat.tools.symbols.doing],
  definition: [copy.chat.tools.definition.done, copy.chat.tools.definition.doing, (arg) => arg('symbol') || copy.chat.tools.definition.unnamed],
  references: [copy.chat.tools.references.done, copy.chat.tools.references.doing, (arg) => arg('symbol') || copy.chat.tools.references.unnamed],
  git_status: [copy.chat.tools.git_status.done, copy.chat.tools.git_status.doing],
  git_diff: [copy.chat.tools.git_diff.done, copy.chat.tools.git_diff.doing],
  git_log: [copy.chat.tools.git_log.done, copy.chat.tools.git_log.doing],
  git_show: [copy.chat.tools.git_show.done, copy.chat.tools.git_show.doing],
  git_blame: [copy.chat.tools.git_blame.done, copy.chat.tools.git_blame.doing, (arg) => base(arg('path')) || copy.chat.tools.git_blame.unnamed],
  git_add: [copy.chat.tools.git_add.done, copy.chat.tools.git_add.doing],
  git_commit: [copy.chat.tools.git_commit.done, copy.chat.tools.git_commit.doing],
  git_switch: [copy.chat.tools.git_switch.done, copy.chat.tools.git_switch.doing, (arg) => arg('branch')],
  spawn_worker: [copy.chat.tools.spawn_worker.done, copy.chat.tools.spawn_worker.doing, (arg) => arg('name')],
  worker_status: [copy.chat.tools.worker_status.done, copy.chat.tools.worker_status.doing],
  worker_merge: [copy.chat.tools.worker_merge.done, copy.chat.tools.worker_merge.doing, (arg) => arg('name') || copy.chat.tools.worker_merge.unnamed],
  worker_discard: [copy.chat.tools.worker_discard.done, copy.chat.tools.worker_discard.doing, (arg) => arg('name')],
  bash_start: [copy.chat.tools.bash_start.done, copy.chat.tools.bash_start.doing],
  bash_output: [copy.chat.tools.bash_output.done, copy.chat.tools.bash_output.doing],
  bash_status: [copy.chat.tools.bash_status.done, copy.chat.tools.bash_status.doing],
  bash_kill: [copy.chat.tools.bash_kill.done, copy.chat.tools.bash_kill.doing],
  run_checks: [copy.chat.tools.run_checks.done, copy.chat.tools.run_checks.doing],
  propose_instructions: [copy.chat.tools.propose_instructions.done, copy.chat.tools.propose_instructions.doing],
  write_todos: [copy.chat.tools.write_todos.done, copy.chat.tools.write_todos.doing],
  ask_user: [copy.chat.tools.ask_user.done, copy.chat.tools.ask_user.doing],
  exit_plan: [copy.chat.tools.exit_plan.done, copy.chat.tools.exit_plan.doing],
  a2ui_show: [copy.chat.tools.a2ui_show.done, copy.chat.tools.a2ui_show.doing],
  flow_patch: [copy.chat.tools.flow_patch.done, copy.chat.tools.flow_patch.doing],
  chat_list: [copy.chat.tools.chat_list.done, copy.chat.tools.chat_list.doing],
  chat_search: [copy.chat.tools.chat_search.done, copy.chat.tools.chat_search.doing],
  chat_read: [copy.chat.tools.chat_read.done, copy.chat.tools.chat_read.doing],
  web_search: [
    copy.chat.tools.web_search.done,
    copy.chat.tools.web_search.doing,
    (arg) => (arg('query') ? copy.chat.tools.web_search.query(arg('query')) : copy.chat.tools.web_search.unnamed)
  ],
  web_fetch: [copy.chat.tools.web_fetch.done, copy.chat.tools.web_fetch.doing, (arg) => (arg('url') && host(arg('url'))) || copy.chat.tools.web_fetch.unnamed],
  huddle_start: [copy.chat.tools.huddle_start.done, copy.chat.tools.huddle_start.doing],
  huddle_add: [copy.chat.tools.huddle_add.done, copy.chat.tools.huddle_add.doing],
  huddle_remove: [copy.chat.tools.huddle_remove.done, copy.chat.tools.huddle_remove.doing, (arg) => arg('member') || copy.chat.tools.huddle_remove.unnamed],
  huddle_end: [copy.chat.tools.huddle_end.done, copy.chat.tools.huddle_end.doing],
  huddle_tell: [copy.chat.tools.huddle_tell.done, copy.chat.tools.huddle_tell.doing, (arg) => arg('member') || copy.chat.tools.huddle_tell.unnamed],
  huddle_post: [copy.chat.tools.huddle_post.done, copy.chat.tools.huddle_post.doing],
  huddle_ask: [copy.chat.tools.huddle_ask.done, copy.chat.tools.huddle_ask.doing, (arg) => arg('member') || copy.chat.tools.huddle_ask.unnamed],
  huddle_reply: [copy.chat.tools.huddle_reply.done, copy.chat.tools.huddle_reply.doing],
  huddle_ask_user: [copy.chat.tools.huddle_ask_user.done, copy.chat.tools.huddle_ask_user.doing],
  huddle_user_answered: [copy.chat.tools.huddle_user_answered.done, copy.chat.tools.huddle_user_answered.doing],
  huddle_done: [copy.chat.tools.huddle_done.done, copy.chat.tools.huddle_done.doing],
  huddle_suggest: [copy.chat.tools.huddle_suggest.done, copy.chat.tools.huddle_suggest.doing],
  memory_forget: [copy.chat.tools.memory_forget.done, copy.chat.tools.memory_forget.doing],
  artifact_claim: [
    copy.chat.tools.artifact_claim.done,
    copy.chat.tools.artifact_claim.doing,
    (arg) => claimedPart(arg('part')) ?? copy.chat.tools.artifact_claim.unnamed
  ],
  artifact_release: [
    copy.chat.tools.artifact_release.done,
    copy.chat.tools.artifact_release.doing,
    (arg) => claimedPart(arg('part')) ?? copy.chat.tools.artifact_release.unnamed
  ],
  artifact_comments: [copy.chat.tools.artifact_comments.done, copy.chat.tools.artifact_comments.doing],
  artifact_comment_reply: [copy.chat.tools.artifact_comment_reply.done, copy.chat.tools.artifact_comment_reply.doing],
  artifact_comment_resolve: [copy.chat.tools.artifact_comment_resolve.done, copy.chat.tools.artifact_comment_resolve.doing],
  huddle_hatch: [copy.chat.tools.huddle_hatch.done, copy.chat.tools.huddle_hatch.doing, (arg) => arg('name') || copy.chat.tools.huddle_hatch.unnamed],
  huddle_experts: [copy.chat.tools.huddle_experts.done, copy.chat.tools.huddle_experts.doing],
  artifact_comment_add: [copy.chat.tools.artifact_comment_add.done, copy.chat.tools.artifact_comment_add.doing]
};

export const humanize = (name: string) => {
  const spaced = name.replace(/[_-]+/g, ' ').trim();

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

export function toolIcon(name: string) {
  if (isShellTool(name)) {
    return <SquareTerminal size={14} />;
  }

  if (name.startsWith('browser_')) {
    return <Globe size={14} />;
  }

  if (name.startsWith('computer_')) {
    return <Monitor size={14} />;
  }

  if (name === 'task') {
    return <Users size={14} />;
  }

  const isAboutFiles = isFileEdit(name) || ['read_file', 'ls', 'glob', 'grep'].includes(name) || name.startsWith('artifact_');

  return isAboutFiles ? <FileText size={14} /> : <Wrench size={14} />;
}

/** Icon and plain-language label for a call. The raw payload is not part of it; it is shown on expand. */
export function toolMeta(name: string, args: Record<string, unknown>, running = false) {
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '');
  const icon = toolIcon(name);
  const words = WORDS[name] ?? featureToolWords(name);
  if (!words) {
    return { icon, label: humanize(name) };
  }

  const detail = words[2]?.(str) ?? '';
  const text = words[running ? 1 : 0];

  return { icon, label: detail ? text.replace('{x}', detail) : text.replace(/ ?“?\{x\}”?/, '') };
}

/** "The agent wants to …": the action in the infinitive. */
export function wants(name: string, args: Record<string, unknown>) {
  const fileName = base(String(args.file_path ?? args.path ?? ''));
  if (name === 'bash_start') {
    return copy.chat.wants.startBackground;
  }

  if (isShellTool(name)) {
    return copy.chat.wants.run;
  }

  if (name === 'write_file') {
    return copy.chat.wants.write(fileName);
  }

  if (name === 'edit_file' || name === 'multi_edit') {
    return copy.chat.wants.edit(fileName);
  }

  if (name === 'delete') {
    return copy.chat.wants.delete(fileName);
  }

  if (name === 'computer_list') {
    return copy.chat.wants.seeApps;
  }

  if (name.startsWith('computer_')) {
    const app = appName(String(args.app ?? copy.chat.wants.anApp));
    const say: Record<string, (app: string) => string> = copy.chat.wants.app;

    return (say[name] ?? copy.chat.wants.app.other)(app);
  }

  return copy.chat.wants.use(humanize(name).toLowerCase());
}

/** What went in: the command for a shell call, else the arguments as JSON (nothing if there are none). */
export function toolInput(name: string, args: Record<string, unknown>) {
  if (isShellTool(name) && typeof args.command === 'string') {
    return args.command;
  }

  const long = Object.entries(args).filter(([, value]) => value !== undefined && value !== '');

  return long.length ? JSON.stringify(Object.fromEntries(long), null, 2) : '';
}
