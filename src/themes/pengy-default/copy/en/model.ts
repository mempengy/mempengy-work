export default {
  default: 'Default',
  shareKey: 'Share key',
  shareKeyTitle: 'Desktop API key',
  shareKeyHint: 'Share temporarily for this cloud session only.',
  shareKeyShared: 'Shared for session',
  useDesktopKey: 'Use a desktop key…',
  useDesktopKeyHint: 'To use your own API key in this cloud chat, open the model picker and choose Use a desktop key…',
  chooseDesktopKey: 'Choose desktop key',
  desktopKeySessionOnly: 'Session only · never saved',
  httpKeySharing: 'This connection sends your key over unencrypted HTTP.',
  desktopKeyNone: 'No desktop API keys connected',
  desktopKeySettings: 'Settings',
  desktopKeyShareConfirm: (provider: string, host: string) =>
    `Share your ${provider} key with ${host} for this session? It stays in memory and isn’t stored on the server.`,
  desktopKeyShareAction: 'Share & use',
  desktopKeySharing: 'Sharing…',
  desktopKeySharedLabel: 'Shared',
  desktopKeyShareLabel: 'Share',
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
