import { randomUUID } from 'node:crypto'
import { createMiddleware, tool, ToolMessage } from 'langchain'
import { z } from 'zod'

/**
 * A code chat is offered about 30 tools for its own work, and the app has some 40 more for documents, diagrams, Office files and the
 * browser. Every tool definition is sent with every model call, and the more there are to choose from, the more often the model picks
 * the wrong one. So those four groups start out hidden in a code chat; `use_tools` switches a group on when the work needs it.
 *
 * What is switched on is read from the chat itself (the `use_tools` calls in its history), not kept anywhere else, so it survives a
 * restart, a rewind and a fork, and a summary cannot lose it.
 */

export interface ToolGroup {
  /** What the group is for, as the agent reads it. */
  summary: string
  tools: string[]
}

export const TOOL_GROUPS: Record<string, ToolGroup> = {
  documents: {
    summary: 'written deliverables that are not part of the project: design docs, plans, reports (artifacts, with comments), and Word or Excel files',
    tools: ['artifact_create', 'artifact_read', 'artifact_edit', 'artifact_list', 'artifact_rename', 'artifact_section', 'artifact_comments', 'artifact_comment_add', 'artifact_comment_reply', 'artifact_comment_resolve', 'write_docx', 'write_xlsx']
  },
  visuals: {
    summary: 'diagrams and mockups: interactive flow diagrams, small UI panels (a2ui) and HTML prototypes',
    tools: ['flow_create', 'flow_update', 'a2ui_create', 'a2ui_show', 'a2ui_update', 'html_create', 'html_update']
  },
  office: {
    summary: 'Excel and PowerPoint files the user can edit beside the chat',
    tools: ['office_create', 'office_find', 'office_outline', 'office_preview', 'office_read', 'office_replace', 'pptx_edit', 'xlsx_write']
  },
  browser: {
    summary: 'a real browser, to look at a running app or a page that needs scripts, sign-in or clicking',
    tools: ['browser_list_tabs', 'browser_navigate', 'browser_open_tab', 'browser_snapshot', 'browser_extract_text', 'browser_click', 'browser_type', 'browser_show', 'browser_hide', 'browser_close_tab']
  }
}

export const GROUP_NAMES = Object.keys(TOOL_GROUPS)

const GROUP_OF = new Map<string, string>(Object.entries(TOOL_GROUPS).flatMap(([g, v]) => v.tools.map((t) => [t, g] as [string, string])))

/** The group a tool is held back in, or undefined for a tool that is always offered. */
export const groupOf = (tool: string): string | undefined => GROUP_OF.get(tool)

/** One line per group, for the prompt. */
export const groupIndex = (): string => GROUP_NAMES.map((g) => `${g} (${TOOL_GROUPS[g].summary})`).join('; ')

interface CallLike {
  name?: string
  args?: unknown
}

/** The groups the chat has switched on: every valid group named in a `use_tools` call in its history. */
export function loadedGroups(messages: readonly unknown[] | undefined): Set<string> {
  const on = new Set<string>()
  for (const m of messages ?? []) {
    const calls = (m as { tool_calls?: CallLike[] })?.tool_calls
    if (!Array.isArray(calls)) continue
    for (const c of calls) {
      if (c?.name !== 'use_tools') continue
      const groups = (c.args as { groups?: unknown } | undefined)?.groups
      if (Array.isArray(groups)) for (const g of groups) if (typeof g === 'string' && TOOL_GROUPS[g]) on.add(g)
    }
  }
  return on
}

const hiddenFor = (loaded: Set<string>): Set<string> => new Set([...GROUP_OF].filter(([, g]) => !loaded.has(g)).map(([t]) => t))

/** `use_tools`: switches groups on. The call itself is what the chat remembers; see `loadedGroups`. */
export function toolGroupTools() {
  return [
    tool(
      async ({ groups }: { groups: string[] }): Promise<string> => {
        const bad = groups.filter((g) => !TOOL_GROUPS[g])
        if (bad.length) return `Error: no tool group named ${bad.map((g) => `"${g}"`).join(', ')}. The groups are: ${GROUP_NAMES.join(', ')}.`
        return `Now available: ${groups.map((g) => `${g}: ${TOOL_GROUPS[g].tools.join(', ')}`).join('; ')}. Use them from your next step.`
      },
      {
        name: 'use_tools',
        description: `Make more tools available. Some tools are not loaded until you ask for them, to keep your tool list short. Groups: ${groupIndex()}. Ask for a group only when the work needs it, name all the groups you need in one call, and they stay available for the rest of the chat.`,
        schema: z.object({ groups: z.array(z.enum(GROUP_NAMES as [string, ...string[]])).min(1).describe('The groups to load, for example ["documents"].') })
      }
    )
  ]
}

const NOT_LOADED = (name: string, group: string) => `${name} is in the "${group}" tool group, which is not loaded yet. Call use_tools with groups: ["${group}"] first, then use it.`

/** Hides the tool groups that this chat has not switched on, and refuses a call to one. */
export function deferTools() {
  return createMiddleware({
    name: 'deferTools',
    wrapModelCall: (request, handler) => {
      const hidden = hiddenFor(loadedGroups(request.messages as unknown[]))
      return handler({ ...request, tools: request.tools.filter((t) => !hidden.has((t as { name?: string }).name ?? '')) })
    },
    wrapToolCall: (request, handler) => {
      const name = request.toolCall.name
      const group = groupOf(name)
      if (!group || loadedGroups((request.state as { messages?: unknown[] } | undefined)?.messages).has(group)) return handler(request)
      return new ToolMessage({ content: NOT_LOADED(name, group), tool_call_id: request.toolCall.id ?? randomUUID(), name, status: 'error' })
    }
  })
}
