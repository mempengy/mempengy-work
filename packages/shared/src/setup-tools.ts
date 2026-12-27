/** What each tool for the user's skills, plugins, marketplaces and connectors may do. The policy table takes these in. */
export const SETUP_TOOL_EFFECTS = {
  extensions_list: 'read',
  skill_read: 'read',
  skill_preview: 'read',
  plugin_inspect: 'read',
  skill_create: 'customize',
  skill_set: 'customize',
  plugin_set: 'customize',
  marketplace_refresh: 'customize',
  skill_install: 'install',
  skill_remove: 'install',
  plugin_add: 'install',
  plugin_remove: 'install',
  marketplace_add: 'install',
  marketplace_remove: 'install',
  connector_add: 'install',
  connector_remove: 'install'
} as const;
