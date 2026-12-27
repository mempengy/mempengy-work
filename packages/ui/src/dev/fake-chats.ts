// Chats, workspaces, projects and the agent. Part of the stand-in backend, see fakeBackend.
import { matchesWords } from '@mempengy/shared/search';
import { type PermissionMode, type ThreadMode } from '@mempengy/shared/events';
import { type ProjectInfo, type SideChatInfo, type ThreadRow, type WorkspaceTree } from '@mempengy/shared/ipc';
import { threads as mockThreads } from './mock';
import { stateOf } from '../agent';
import { fakeAnswer, fakeItems, fakeSnapshot, fakeQueue, fakeRelease, fakeResume, fakeSend, fakeSteerSubagent, fakeStop } from './fakeAgent';
import { fakeSettings, settings } from './fake-settings';
import type { Answers } from './fake-answers';

let fakeTree: WorkspaceTree = {
  workspaces: [{ id: 'ws-personal', name: 'Personal', createdAt: Date.now() - 86_400_000 }],
  projects: [
    {
      id: 'proj-demo',
      workspaceId: 'ws-personal',
      name: 'pengy-harness',
      instructions: '',
      folderPath: '/Users/demo/pengy-harness',
      extraFolders: ['/Users/demo/design-system'],
      mode: 'code',
      allowedCommands: ['npm test'],
      createdAt: Date.now() - 86_400_000
    },
    {
      id: 'proj-notes',
      workspaceId: 'ws-personal',
      name: 'Research notes',
      instructions: 'Keep summaries concise.',
      folderPath: null,
      extraFolders: [],
      mode: 'work',
      allowedCommands: [],
      createdAt: Date.now() - 43_200_000
    }
  ]
};

const fakeProjectId = (title: string, i: number): string | null => {
  if (/refactor|fix|test/i.test(title)) {
    return 'proj-demo';
  }

  return i === 0 ? 'proj-notes' : null;
};

let fakeThreads: ThreadRow[] = mockThreads.map((thread, i) => ({
  id: thread.id,
  title: thread.title,
  workspace: fakeSettings.workspace,
  workspaceId: 'ws-personal',
  projectId: fakeProjectId(thread.title, i),
  model: fakeSettings.activeModel,
  mode: (/refactor|fix|test/i.test(thread.title) ? 'code' : 'work') as ThreadMode,
  plan: false,
  modes: [],
  permission: null,
  sandbox: null,
  updatedAt: Date.now() - i * 3_600_000
}));

const fakeSideChats = new Map<string, SideChatInfo[]>();

export const chatAnswers: Answers = {
  'agent:compact': () => undefined,
  'agent:resumeLost': () => false,
  'threads:list': async () => {
    const sideIds = new Set([...fakeSideChats.values()].flatMap((items) => items.map((item) => item.thread.id)));

    return fakeThreads.filter((thread) => !sideIds.has(thread.id));
  },
  'threads:page': async (...args) => {
    const rows = (await chatAnswers['threads:list']!()) as ThreadRow[];
    const end = Number(args[0]) + Number(args[1]);

    return { rows: rows.slice(Number(args[0]), end), more: rows.length > end };
  },
  'threads:titles': async (query, mode) => {
    const rows = await chatAnswers['threads:list']!();

    return rows.filter((row) => row.mode === mode && matchesWords(row.title, query)).slice(0, 8);
  },
  'threads:search': async (...args) => {
    const query = String(args[0]).toLowerCase().trim();
    if (!query) {
      return [];
    }

    return fakeThreads.flatMap((thread) => {
      const it = (fakeItems[thread.id] ?? []).find((i) => i.kind === 'user' && i.text.toLowerCase().includes(query));

      return it && it.kind === 'user' ? [{ threadId: thread.id, snippet: it.text.slice(0, 120) }] : [];
    });
  },
  'artifacts:search': async () => [],
  'files:search': async () => [],
  'threads:create': async (...args) => {
    const pid = (args[1] as string | null | undefined) ?? null;
    const proj = fakeTree.projects.find((project) => project.id === pid);
    const thread: ThreadRow = {
      id: crypto.randomUUID(),
      title: args[0] ?? 'New chat',
      workspace: proj?.folderPath ?? null,
      workspaceId: proj?.workspaceId ?? (args[2] as string | null) ?? null,
      projectId: pid,
      model: settings.activeModel,
      mode: proj?.mode ?? (args[3] as ThreadMode | undefined) ?? 'work',
      plan: false,
      modes: [],
      permission: (args[5] as PermissionMode | undefined) ?? settings.permissionMode,
      sandbox: null,
      updatedAt: Date.now()
    };
    fakeThreads = [thread, ...fakeThreads];

    return thread;
  },
  'threads:move': async (...args) => {
    fakeThreads = fakeThreads.map((thread) =>
      thread.id === args[0]
        ? {
            ...thread,
            projectId: (args[1] as string | null) ?? null,
            workspaceId: fakeTree.projects.find((project) => project.id === (args[1] as string | null))?.workspaceId ?? thread.workspaceId
          }
        : thread
    );
  },
  'threads:moveWorkspace': async (...args) => {
    fakeThreads = fakeThreads.map((thread) =>
      thread.id === args[0] ? { ...thread, workspaceId: (args[1] as string | null) ?? null, projectId: null } : thread
    );
  },
  'workspaces:list': async () => ({ workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] }),
  'workspaces:create': async (...args) => {
    const workspace = { id: crypto.randomUUID(), name: String(args[0] || 'Workspace').trim() || 'Workspace', createdAt: Date.now() };
    fakeTree = { ...fakeTree, workspaces: [...fakeTree.workspaces, workspace] };

    return { createdId: workspace.id, workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'workspaces:rename': async (...args) => {
    fakeTree = {
      ...fakeTree,
      workspaces: fakeTree.workspaces.map((workspace) =>
        workspace.id === args[0] ? { ...workspace, name: String(args[1] || workspace.name).trim() || workspace.name } : workspace
      )
    };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'workspaces:delete': async (...args) => {
    if (fakeTree.workspaces.length <= 1) {
      throw new Error('Keep at least one workspace.');
    }

    const removed = new Set(fakeTree.projects.filter((project) => project.workspaceId === args[0]).map((project) => project.id));
    fakeThreads = fakeThreads.map((thread) => (thread.projectId && removed.has(thread.projectId) ? { ...thread, projectId: null } : thread));
    const remaining = fakeTree.workspaces.find((workspace) => workspace.id !== args[0])?.id ?? null;
    fakeThreads = fakeThreads.map((thread) => (thread.workspaceId === args[0] || !thread.workspaceId ? { ...thread, workspaceId: remaining } : thread));
    fakeTree = {
      workspaces: fakeTree.workspaces.filter((workspace) => workspace.id !== args[0]),
      projects: fakeTree.projects.filter((project) => project.workspaceId !== args[0])
    };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:create': async (...args) => {
    const [wsId, name, instructions, folderPath, pmode, extra] = args;
    const project: ProjectInfo = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      name: (name || 'Project').trim() || 'Project',
      instructions: instructions ?? '',
      folderPath: folderPath || null,
      extraFolders: extra ?? [],
      mode: pmode ?? 'work',
      allowedCommands: [],
      createdAt: Date.now()
    };
    fakeTree = { ...fakeTree, projects: [...fakeTree.projects, project] };

    return { createdId: project.id, workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:missingFolders': async () => [],
  'projects:update': async (...args) => {
    const [id, patch] = args;
    fakeTree = {
      ...fakeTree,
      projects: fakeTree.projects.map((project) =>
        project.id === id ? { ...project, ...patch, folderPath: patch.folderPath !== undefined ? patch.folderPath || null : project.folderPath } : project
      )
    };
    if (patch.workspaceId) {
      fakeThreads = fakeThreads.map((thread) => (thread.projectId === id ? { ...thread, workspaceId: patch.workspaceId! } : thread));
    }

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:delete': async (...args) => {
    fakeThreads = fakeThreads.map((thread) => (thread.projectId === args[0] ? { ...thread, projectId: null } : thread));
    fakeTree = { ...fakeTree, projects: fakeTree.projects.filter((project) => project.id !== args[0]) };

    return { workspaces: [...fakeTree.workspaces], projects: [...fakeTree.projects] };
  },
  'projects:pickFolder': async () => '/Users/demo/new-project',
  'projects:activate': async (...args) => {
    const project = fakeTree.projects.find((item) => item.id === args[0]);
    settings.workspace = project?.folderPath ?? null;

    return { ...settings };
  },
  'threads:setPermission': async (...args) => {
    fakeThreads = fakeThreads.map((thread) => (thread.id === args[0] ? { ...thread, permission: args[1] } : thread));
  },
  'folder:details': async () => ({
    repositoryUrl: 'https://github.com/you/app',
    apps: [
      { id: 'vscode', label: 'Visual Studio Code' },
      { id: 'terminal', label: 'Terminal' }
    ]
  }),
  'folder:reveal': async () => {},
  'folder:openRepository': async () => {},
  'folder:openIn': async () => {},
  'threads:setSandbox': async (...args) => {
    fakeThreads = fakeThreads.map((thread) => (thread.id === args[0] ? { ...thread, sandbox: !!args[1] } : thread));
  },
  'threads:environment': async (...args) => ({
    folder: '/Users/demo/pengy-harness',
    sandbox: fakeThreads.find((thread) => thread.id === args[0])?.sandbox ?? null,
    isSandboxLocked: false
  }),
  'threads:setMode': async (...args) => {
    const [id, feature, isOn] = args as [string, string, boolean];
    fakeThreads = fakeThreads.map((thread) =>
      thread.id === id ? { ...thread, modes: isOn ? [...new Set([...thread.modes, feature])] : thread.modes.filter((other) => other !== feature) } : thread
    );
  },
  'threads:setPlan': async (...args) => {
    fakeThreads = fakeThreads.map((thread) => (thread.id === args[0] ? { ...thread, plan: !!args[1] } : thread));
  },
  'threads:rename': async (...args) => {
    fakeThreads = fakeThreads.map((thread) => (thread.id === args[0] ? { ...thread, title: args[1] } : thread));
  },
  'threads:delete': async (...args) => {
    fakeThreads = fakeThreads.filter((thread) => thread.id !== args[0]);
    for (const [parentId, items] of fakeSideChats) {
      fakeSideChats.set(
        parentId,
        items.filter((item) => item.thread.id !== args[0])
      );
    }

    return;
  },
  'threads:load': async (...args) => [...(fakeItems[args[0]] ?? [])],
  'threads:export': async () => null,
  'threads:exportMarkdown': async () => ({ filename: 'chat.md', content: '' }),
  'chat:attach': async () => [],
  'chat:snapshot': async (...args) => fakeSnapshot(args[0]),
  'threads:rewindPreview': async () => ({
    recorded: true,
    files: [
      { path: 'hello.txt', status: 'D' },
      { path: 'research/notes.md', status: 'M' }
    ]
  }),
  'threads:rewind': async (...args) => {
    const [tid, userIndex] = args;
    const items = fakeItems[tid] ?? [];
    let seen = 0;
    const idx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex);
    if (idx === -1) {
      throw new Error('Message not found.');
    }

    const userItem = items[idx] as Extract<(typeof items)[number], { kind: 'user' }>;
    fakeItems[tid] = items.slice(0, idx);

    return { text: userItem.text, attachments: userItem.attachments };
  },
  'threads:fork': async (...args) => {
    const [tid, userIndex] = args;
    const src = fakeThreads.find((thread) => thread.id === tid);
    if (!src) {
      throw new Error('Conversation not found.');
    }

    const items = fakeItems[tid] ?? [];
    let cut = items.length;
    if (userIndex !== undefined) {
      let seen = 0;
      const curIdx = items.findIndex((it) => it.kind === 'user' && seen++ === userIndex);
      if (curIdx === -1) {
        throw new Error('Message not found.');
      }

      cut = curIdx;
    }

    const forked: ThreadRow = {
      ...src,
      id: crypto.randomUUID(),
      title: src.title.endsWith(' (fork)') ? src.title : `${src.title} (fork)`,
      parentId: tid,
      updatedAt: Date.now()
    };
    fakeItems[forked.id] = items.slice(0, cut).map((item) => ({ ...item }));
    fakeThreads = [forked, ...fakeThreads];

    return forked;
  },
  'threads:createSideChat': async (...args) => {
    const [tid, userIndex, source] = args;
    const src = fakeThreads.find((candidate) => candidate.id === tid);
    if (!src) {
      throw new Error('Conversation not found.');
    }

    const items = fakeItems[tid] ?? [];
    if (userIndex !== undefined && !items.filter((it) => it.kind === 'user')[userIndex]) {
      throw new Error('The selected conversation point is no longer available.');
    }

    const thread: ThreadRow = { ...src, id: crypto.randomUUID(), title: `Side chat · ${source.label.slice(0, 42)}`, parentId: tid, updatedAt: Date.now() };
    fakeItems[thread.id] = [];
    const sideChat = { thread, source };
    fakeSideChats.set(tid, [sideChat, ...(fakeSideChats.get(tid) ?? [])]);
    fakeThreads = [thread, ...fakeThreads];

    return thread;
  },
  'sideChats:list': async (...args) => [...(fakeSideChats.get(args[0]) ?? [])],
  'chat:submit': async (...args) => {
    const [threadId, text, attachments] = args;
    if (['running', 'approval'].includes(stateOf(threadId).status)) {
      return fakeQueue('add', threadId, text, attachments) ? 'queued' : 'queueFull';
    }

    fakeSend(threadId, text);

    return 'sent' as const;
  },
  'agent:send': async (...args) => {
    fakeSend(args[0], args[1]);
  },
  'agent:resume': async (...args) => {
    fakeResume(args[0], args[1]);
  },
  'attachments:add': async (...args) => ({
    id: crypto.randomUUID(),
    name: args[0],
    kind: String(args[1]).startsWith('image/') ? 'image' : 'text',
    mime: args[1],
    size: args[2].byteLength
  }),
  'attachments:data': async () => null,
  'attachments:remove': () => undefined,
  'agent:answer': async (...args) => {
    fakeAnswer(args[0], args[1], args[2]);
  },
  'agent:stop': async (...args) => {
    fakeStop(args[0]);
  },
  'queue:remove': async (...args) => {
    fakeQueue('remove', args[0], args[1]);
  },
  'queue:sendNow': async (...args) => {
    fakeQueue('sendNow', args[0], args[1]);

    return 'sent' as const;
  },
  'queue:release': async (...args) => {
    fakeRelease(args[0], args[1]);
  },
  'subagent:steer': async (...args) => fakeSteerSubagent(args[0], args[1], args[2]),
  'queue:clear': async (...args) => {
    fakeQueue('clear', args[0]);
  },
  'queue:resume': async (...args) => {
    fakeQueue('resume', args[0]);
  }
};
