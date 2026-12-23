import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createStoreServer, shop } from '../../../src/server.ts';

/** The shop's tools over MCP (Streamable HTTP, without sessions). */
export async function POST(request: Request) {
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await createStoreServer(shop()).connect(transport as never);
  return transport.handleRequest(request);
}
