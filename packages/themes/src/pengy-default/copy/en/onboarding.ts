import { theme } from '../../theme';

export default {
  providers: 'Providers',
  later: 'I’ll do this later',
  callYou: 'What should I call you?',
  callYouExample: 'Your first name or nickname',
  welcome: `Welcome to ${theme.brand.appName}`,
  nice: (user?: string | null) => `Nice to meet you${user ? `, ${user}` : ''}`,
  ready: (user?: string | null) => `The ice is broken${user ? `, ${user}` : ''}`,
  providersHint: 'Connect any provider and I’ll use it to think.',
  other: 'Other…',
  step: (current: string | number | null | undefined, total: string | number | null | undefined) => `Step ${current} of ${total}`,
  finish: 'Start working',
  start: 'Pick somewhere to start, or just tell me what’s on your mind.',
  needModel: 'I need a model to think with. Pick a provider and I’ll take it from there.',
  lookAround: 'Look around all you like. Connect a model when you’re ready and I’ll get to work.',
  haveModel: 'You’re all set, I already have a model to think with. Add another provider if you like.',
  noStorage: 'Secure storage is unavailable, so API keys cannot be saved. A local model still works: see Other…',
  intro: (persona: string | number | null | undefined) =>
    `I’m ${persona}, your helpful penguin. I can research, write and build with you, right here in your workspace.`
};
