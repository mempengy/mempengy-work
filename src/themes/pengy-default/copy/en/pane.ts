export default {
  comments: 'Comments',
  contents: 'Contents',
  closeTab: 'Close tab',
  downloadCanvas: 'Download canvas',
  downloadJson: 'Download as JSON',
  downloadMarkdown: 'Download as Markdown',
  contentsNeeds: 'Contents (needs two or more headings)',
  area: {
    ask: (name: string | number | null | undefined) => `Ask ${name}`,
    failed: 'Could not cut out that area.',
    example: 'e.g. What does this mean? or Why does this look broken?',
    hint: 'Drag to select an area. Esc to cancel.'
  },
  artifacts: {
    title: 'Artifacts',
    deleteFile: 'The file and its version history are removed. This cannot be undone.',
    deleteNamed: (title: string | number | null | undefined) => `Delete “${title}”?`,
    fallbackName: 'artifact',
    none: 'No artifacts yet',
    actions: 'Artifact actions',
    open: (title: string | number | null | undefined) => `Open ${title}`,
    actionsFor: (title: string | number | null | undefined) => `Actions for ${title}`,
    noneDetail: 'Artifacts created in this chat will appear here.',
    deleteArtifact: 'The artifact and its version history are removed. This cannot be undone.',
    edited: (when: string | number | null | undefined, by: string | number | null | undefined) => `Edited ${when}${by}`
  },
  browser: {
    reload: 'Reload',
    cancelSelection: 'Cancel selection',
    takeOver: 'Take over this tab',
    handBack: 'Hand back to the agent',
    address: 'Search or enter address',
    noImages: "This model can't read images",
    askArea: 'Ask about an area of the page',
    stopAgent: 'Stop the agent using this tab',
    noPage: 'There is no page to capture yet.',
    captureFailed: 'Could not capture browser preview'
  },
  changes: {
    cleanOn: 'Clean on ',
    thisBranch: 'this branch',
    mainFolder: 'Main folder: ',
    detached: 'detached HEAD',
    nothing: 'Nothing to commit.',
    onlyBinary: 'Only binary or very large files changed.',
    changedOn: (count: number) => `${count} file${count === 1 ? '' : 's'} changed on `,
    counts: (staged: string | number | null | undefined, unstaged: string | number | null | undefined, untracked: string | number | null | undefined) =>
      `${staged} staged · ${unstaged} modified · ${untracked} new`,
    notRepo: "This chat's folder is not a git repository, so there is nothing to compare against."
  },
  tabs: {
    files: 'Files',
    changes: 'Changes',
    experts: 'Huddle',
    artifacts: 'Artifacts',
    sideChats: 'Side chats',
    browser: 'New browser tab',
    recent: 'Recently closed',
    jobs: 'Background tasks',
    open: 'Open a tab',
    openGroup: 'Open',
    browserShort: 'Browser'
  },
  files: {
    chat: 'chat',
    folders: 'Folders',
    project: 'project',
    deleteAsk: 'Delete?',
    chatFiles: 'Chat files',
    none: 'No files yet',
    reload: 'Reload files',
    deleteFolder: 'Delete folder',
    clean: 'Working tree clean.',
    missingFolder: "Can't find this folder",
    changedHere: 'Changed in this chat',
    deleteNamed: (name: string) => `Delete “${name}”?`,
    deleteFolderNamed: (name: string) => `Delete folder “${name}”?`,
    uncommitted: (branch: string | number | null | undefined) => `Uncommitted on ${branch}`,
    deleteDetail: 'This permanently deletes the file from your computer. This action cannot be undone.',
    noneDetail: (where: string | number | null | undefined) => `Files the agent creates or edits in this ${where} will show up here.`,
    deleteFolderDetail: 'This permanently deletes the folder and everything inside it from your computer. This action cannot be undone.'
  },
  jobs: {
    noOutput: 'No output.',
    waiting: 'Waiting for output…',
    commands: 'Commands',
    stopped: 'stopped',
    stop: 'Stop job',
    exit: (code: string | number | null | undefined) => `exit ${code}`,
    none: 'Nothing running in the background',
    done: (elapsed: string | number | null | undefined) => `done · ${elapsed}`,
    openPort: (port: string | number | null | undefined) => `Open http://localhost:${port} in a browser tab`,
    noneDetail: 'Builds, tests, dev servers, subagents and workers show up here while they run.'
  },
  diff: {
    added: 'added',
    deleted: 'deleted',
    none: 'No text diff for this file: it may be binary or too large.'
  },
  newArtifact: {
    spreadsheet: 'Excel spreadsheet',
    presentation: 'PowerPoint presentation'
  },
  subagents: {
    title: 'Subagents',
    one: 'Subagent',
    noActivity: 'No activity was recorded for this task.',
    gone: 'This task is no longer in the conversation',
    named: (name: string) => `Subagent: ${name}`,
    model: 'Model',
    placeholder: 'Message this subagent',
    send: 'Send',
    waiting: 'Sends after this step',
    notDelivered: 'Not delivered',
    sendToChat: 'Send to chat',
    refused: 'Not sent. The subagent has finished, or too many messages are waiting.'
  },
  workers: {
    title: 'Workers',
    merged: 'Merged',
    discarded: 'Discarded',
    interrupted: 'Interrupted',
    needsYou: (name: string | number | null | undefined) => `${name} needs you`,
    many: (count: string | number | null | undefined) => `${count} workers need you`,
    oneWaiting: (name: string | number | null | undefined) => `${name} is waiting for your OK. Open it.`
  }
};
