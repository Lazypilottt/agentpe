import { SwitchClient } from '@agentpe/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, test } from 'vitest';
import { createPaymentServer } from '../src/index.ts';

/** An MCP client connected to the tools, with [reply] standing in for the switch. */
async function connect(reply: (request: Request) => Promise<Response> | Response) {
  const client = new SwitchClient({
    baseUrl: 'http://switch.test',
    token: 'agent_x',
    fetch: async (url, init) => reply(new Request(url as string, init)),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'test', version: '1' });
  await createPaymentServer(client, (id) => `[${id}]`).connect(a);
  await mcp.connect(b);
  return mcp;
}

const payment = {
  block_id: 'blk_1',
  payee_vpa: 'shop@agentpe',
  amount_paise: 100,
  idempotency_key: 'k1',
};
const text = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text;

test('the tools say their limits and what they do', async () => {
  const { tools } = await (await connect(() => new Response('{}'))).listTools();
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  expect(Object.keys(byName)).toEqual([
    'list_funding_options',
    'request_reserve_block',
    'pay_from_block',
    'pay_via_delegation',
    'check_payment_status',
    'request_refund',
  ]);
  expect(byName.request_reserve_block!.description).toContain('[reserve.block.max_amount]');
  expect(byName.request_reserve_block!.description).toContain('[reserve.block.max_validity]');
  expect(byName.pay_via_delegation!.description).toContain('[circle.software.per_txn_cap]');
  expect(byName.check_payment_status!.description).toContain('after a timeout');
  expect(byName.check_payment_status!.annotations?.readOnlyHint).toBe(true);
  expect(byName.pay_from_block!.annotations?.destructiveHint).toBe(true);
});

test('the key and token reach the switch', async () => {
  let seen: Request | undefined;
  const mcp = await connect((request) => {
    seen = request;
    return Response.json({ result: 'SUCCESS' });
  });
  await mcp.callTool({ name: 'pay_from_block', arguments: payment });
  expect(seen!.headers.get('idempotency-key')).toBe('k1');
  expect(seen!.headers.get('authorization')).toBe('Bearer agent_x');
});

test('no answer means check first, never pay again', async () => {
  const silent = [
    () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
  ];
  for (const reply of silent) {
    const mcp = await connect(reply);
    const result = await mcp.callTool({ name: 'pay_from_block', arguments: payment });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('may or may not have gone through');
    expect(text(result)).toContain('check_payment_status');
  }
});

test('only a bank that is down is worth another try, and it needs a new key', async () => {
  const refusal = async (code: string) => {
    const error = { code, message: 'Refused.' };
    const mcp = await connect(() => Response.json({ result: 'FAILURE', error }, { status: 422 }));
    return text(await mcp.callTool({ name: 'pay_from_block', arguments: payment }));
  };
  expect(await refusal('bank_unavailable')).toContain('new idempotency_key');
  expect(await refusal('block_not_active')).not.toContain('idempotency_key');
});

test('an ID cannot reach another path in the switch', async () => {
  let path = '';
  const mcp = await connect((request) => {
    path = new URL(request.url).pathname;
    return Response.json({ result: 'SUCCESS' });
  });
  await mcp.callTool({
    name: 'pay_from_block',
    arguments: { ...payment, block_id: '../../upi/ReqPay?' },
  });
  expect(path).toBe('/reserve/blocks/..%2F..%2Fupi%2FReqPay%3F/debits');
});

test('a made-up ID next to a good order reference does not hide the payment', async () => {
  const sent = { id: 'txn_9', status: 'success', amount_paise: 100, payee_vpa: 'shop@agentpe' };
  const mcp = await connect((request) => {
    const { pathname, search } = new URL(request.url);
    if (pathname === '/me/transactions') {
      return Response.json(search === '?client_ref=order-1' ? [{ ...sent, kind: 'pay' }] : []);
    }
    if (pathname === '/me/approvals') return Response.json([]);
    const error = { code: 'not_found', message: 'No such transaction.' };
    return Response.json({ error }, { status: 404 });
  });
  const check = (args: object) =>
    mcp.callTool({ name: 'check_payment_status', arguments: args as Record<string, unknown> });
  for (const id of ['txn_', 'order-1']) {
    expect(text(await check({ id, order_reference: 'order-1' }))).toContain(
      'Paid ₹1 to shop@agentpe.',
    );
    expect((await check({ id })).isError).toBe(true);
  }
});
