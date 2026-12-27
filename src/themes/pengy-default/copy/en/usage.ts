export default {
  resetting: 'Resetting…',
  title: 'Usage limits',
  resetsSoon: 'Resets in <1m',
  checking: 'Checking usage…',
  resetsMinutes: (mins: string | number | null | undefined) => `Resets in ${mins}m`,
  refresh: 'Refresh usage limits',
  spent: (amount: string | number | null | undefined) => `${amount} spent`,
  updated: (when: string | number | null | undefined) => `Updated ${when}`,
  none: 'No usage limits reported yet.',
  manage: 'Manage usage',
  resetsHours: (hours: number, mins: number) => `Resets in ${hours}h ${mins}m`,
  resetsDays: (days: number, hours: number) => `Resets in ${days}d ${hours}h`,
  sendFirst: 'Send a message to see rate-limit usage.',
  requests: (used: string | number | null | undefined, limit: string | number | null | undefined) => `${used} / ${limit} req`,
  tokens: (used: string | number | null | undefined, limit: string | number | null | undefined) => `${used} / ${limit} tokens`
};
