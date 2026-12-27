export type McpAuthKind = 'none' | 'header' | 'oauth' | 'client_credentials';

/** A connected tool server as the interface sees it. Secret values (env, headers) never leave the main process. */
export interface McpServerInfo {
  name: string;
  /** Set when a plugin brought this connector; it is managed from Plugins. */ plugin?: string;
  kind: 'command' | 'url';
  target: string;
  secretNames: string[];
  auth: McpAuthKind;
  /** OAuth only: tokens are stored. */ signedIn?: boolean;
  /** The server wants the user to sign in. */ needsSignIn?: boolean;
  ok?: boolean;
  tools: string[];
  error?: string;
}

/** How to authenticate a remote server. A bearer token is sent as an Authorization header; the rest use OAuth. */
export type McpAuthInput =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'oauth'; clientId?: string; clientSecret?: string; scope?: string }
  | { type: 'client_credentials'; clientId: string; clientSecret: string; scope?: string; issuer?: string };

export interface McpServerInput {
  target: string;
  secrets: { name: string; value: string }[];
  auth?: McpAuthInput;
}
