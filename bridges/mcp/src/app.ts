import { SwitchClient } from '@agentpe/client';
import { TOO_MANY_REQUESTS, type RateLimit } from '@agentpe/client/rate-limit';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registryIsOn } from './experimental.ts';
import { createPaymentServer, readLimits, type Limits } from './index.ts';

export interface AppOptions {
  switchUrl: string;
  host?: string;
  /** Host names this server answers to when it is not on localhost. */
  allowedHosts?: string[];
  timeoutMs?: number;
  /** For a server that anyone can reach. */
  rateLimit?: RateLimit;
}

/**
 * The payment tools over Streamable HTTP at /mcp. Every request carries the agent's token and gets
 * its own server, so nothing is shared between agents.
 */
export function createApp({
  switchUrl,
  host,
  allowedHosts,
  timeoutMs = 10_000,
  rateLimit,
}: AppOptions) {
  const app = createMcpExpressApp({ ...(host && { host }), ...(allowedHosts && { allowedHosts }) });
  let limits: Limits | undefined;

  app.use((req, res, next) => {
    const seconds = rateLimit?.((name) => req.get(name)) ?? 0;
    if (!seconds) return next();
    res.set('Retry-After', String(seconds)).status(429).json(failure(-32000, TOO_MANY_REQUESTS));
  });
  app.post('/mcp', async (req, res) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json(failure(-32001, 'Send the agent token as a Bearer token.'));
      return;
    }
    try {
      limits ??= await readLimits(new SwitchClient({ baseUrl: switchUrl }));
      const client = new SwitchClient({ baseUrl: switchUrl, token, timeoutMs });
      const server = createPaymentServer(client, limits, { registry: await registryIsOn(client) });
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport as never);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('The MCP request failed:', error);
      if (!res.headersSent) res.status(500).json(failure(-32603, 'The switch cannot be reached.'));
    }
  });
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // There are no sessions to resume or end.
  app.all('/mcp', (_req, res) => {
    res.status(405).set('Allow', 'POST').json(failure(-32000, 'Method not allowed.'));
  });
  return app;
}

const failure = (code: number, message: string) => ({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});
