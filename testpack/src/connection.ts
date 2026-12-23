/** Where the sandbox is. The defaults are those of `docker compose up`. */
export async function connection() {
  const { AGENTPE_SWITCH_URL, AGENTPE_MCP_URL, AGENTPE_STORE_URL, SIM_ADMIN_TOKEN } = process.env;
  const switchUrl = AGENTPE_SWITCH_URL ?? 'http://localhost:8080';
  const reachable = await fetch(`${switchUrl}/healthz`).then(
    ({ ok }) => ok,
    () => false,
  );
  if (!reachable) {
    throw new Error('The sandbox is not reachable. Start it with: docker compose up');
  }
  return {
    switchUrl,
    mcpUrl: AGENTPE_MCP_URL ?? 'http://localhost:8100/mcp',
    storeUrl: AGENTPE_STORE_URL ?? 'http://localhost:3000',
    adminToken: SIM_ADMIN_TOKEN ?? 'sandbox-admin',
  };
}
