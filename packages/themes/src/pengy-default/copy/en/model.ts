export default {
  default: 'Default',
  shareKey: 'Allow for session',
  shareKeyTitle: 'My Computer connection',
  shareKeyHint: 'Available for this cloud session only.',
  shareKeyShared: 'Active for session',
  useDesktopKey: 'Use models from My Computer…',
  useDesktopKeyHint: 'To use your own AI models in this cloud chat, open the model picker and choose Use models from My Computer…',
  chooseDesktopKey: 'Choose a provider',
  desktopKeySessionOnly: 'Session only · never saved',
  httpKeySharing: 'Warning: this cloud isn’t using a secure (HTTPS) connection.',
  desktopKeyNone: 'No AI providers connected on My Computer',
  desktopKeySettings: 'Settings',
  desktopKeyShareConfirm: (provider: string, host: string) =>
    `Use your ${provider} connection in ${host} for this session? Your credentials are never saved on the server.`,
  desktopKeyShareAction: 'Allow for this session',
  desktopKeySharing: 'Connecting…',
  desktopKeySharedLabel: 'Active',
  desktopKeyShareLabel: 'Allow',
  personal: 'Personal',
  managed: 'Managed',
  providedBy: (host: string) => `Provided by ${host}`,
  server: 'server',
  orchestrator: {
    name: 'Orchestrator',
    /** Beside the name: the kind of chat it applies to. */
    tag: 'Code',
    about: 'A model each for designing, building and exploring',
    back: 'Back to the models',
    sameAsDesign: 'Same as Design',
    pickBuild: 'Pick a smaller Build model to save cost. Until then, the Design model makes the edits.',
    roles: {
      design: { name: 'Design', does: 'Plans, reviews, talks to you', title: 'Design model', advice: 'Use your strongest model' },
      build: { name: 'Build', does: 'Makes the edits', title: 'Build model', advice: 'A mid-size model is usually enough' },
      explore: { name: 'Explore', does: 'Finds and reads code', title: 'Explore model', advice: 'A small, fast model is usually enough' }
    }
  },
  search: 'Search models',
  choose: 'Choose a model',
  searchPlaceholder: 'Search models…',
  sameAsChatShort: 'same as chat model',
  connectShort: 'connect a provider',
  sameAsChat: 'Same as the chat model',
  noMatch: 'Nothing matches your search.',
  connect: 'Connect a provider…',
  useChat: 'Use the chat model',
  none: "No models yet. Connect a provider and they'll show up here."
};
