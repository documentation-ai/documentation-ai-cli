export interface SetupOptions {
  /** Add the MCP server instead of the official plugin or connector. */
  useMcpServer: boolean;
}

export interface SetupResult {
  /**
   * - `connected`: works already
   * - `added`: the app has the server, and the person signs in
   * - `action`: only the person can add it
   */
  status: 'connected' | 'added' | 'action' | 'failed';
  detail?: string;
  /** What the person does next, in order. */
  steps: string[];
}

export interface AgentApp {
  name: string;
  /** Whether the app is on this computer. Left out for one that runs on the web. */
  isFound?: () => boolean | Promise<boolean>;
  setUp: (options: SetupOptions) => SetupResult | Promise<SetupResult>;
}
