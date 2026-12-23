import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { startSwitch } from '@agentpe/testing';
import { createApp } from '../../bridges/mcp/src/app.ts';

type Route = (request: Request) => Promise<Response>;
type Notice = { type: string; data: Record<string, unknown> };

/** The switch, the payment tools and the shop's own routes, without building the website. */
export async function startSandbox(port: number) {
  const storePort = port + 1;
  const sandbox = await startSwitch(port, {
    DEMO_GROCER_WEBHOOK_URL: `http://127.0.0.1:${storePort}/api/webhooks/agentpe`,
  });
  process.env.AGENTPE_SWITCH_URL = sandbox.baseUrl;
  const [mcp, sim, webhooks] = await Promise.all([
    import('../../store/app/api/mcp/route.ts'),
    import('../../store/app/api/sim/route.ts'),
    import('../../store/app/api/webhooks/agentpe/route.ts'),
  ]);
  let careless: ((notice: Notice) => Promise<void>) | undefined;
  const store = await serve(storePort, {
    '/api/mcp': mcp.POST,
    '/api/sim': sim.POST,
    '/api/webhooks/agentpe': async (request) => {
      if (!careless) return webhooks.POST(request);
      await careless((await request.json()) as Notice);
      return new Response(null, { status: 204 });
    },
  });
  // Gives up sooner than usual, so that the tests do not wait ten seconds for a lost answer.
  const tools = createApp({ switchUrl: sandbox.baseUrl, timeoutMs: 1_000 }).listen(0, '127.0.0.1');
  await new Promise((resolve) => tools.once('listening', resolve));
  return {
    switchUrl: sandbox.baseUrl,
    storeUrl: `http://127.0.0.1:${storePort}`,
    mcpUrl: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
    pace: {
      responseDelayMs: 1_500,
      lateSeconds: [3, 4] as [number, number],
      outageSeconds: [2, 3] as [number, number],
    },
    /** Puts another shop's code in place of the demo shop's when a payment notice comes in. */
    onNotice: (run: typeof careless) => (careless = run),
    stop: async () => {
      store.close();
      tools.close();
      await sandbox.stop();
    },
  };
}

async function serve(port: number, routes: Record<string, Route>): Promise<Server> {
  const server = createServer(async (incoming, outgoing) => {
    const route = routes[incoming.url ?? ''];
    if (!route) return void outgoing.writeHead(404).end();
    const headers = new Headers(incoming.headers as Record<string, string>);
    const body = new Uint8Array(await buffer(incoming));
    const url = `http://127.0.0.1:${port}${incoming.url}`;
    const answer = await route(new Request(url, { method: 'POST', headers, body })).catch(
      // As the real website would. The switch then sends its notice again.
      () => new Response(null, { status: 500 }),
    );
    outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
    outgoing.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return server;
}
