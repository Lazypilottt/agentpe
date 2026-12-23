import { expect, test } from 'vitest';
import { SwitchClient, SwitchError, parseEvents, rupees } from '../src/index.ts';

function clientAnswering(status: number, body: unknown, seen: Request[] = []) {
  return new SwitchClient({
    baseUrl: 'http://switch.test',
    token: 'agent_x',
    fetch: async (url, init) => {
      seen.push(new Request(url as string, init));
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    },
  });
}

test('changes carry the token and an idempotency key; reads carry no key', async () => {
  const seen: Request[] = [];
  const client = clientAnswering(200, {}, seen);
  await client.post('/a', { x: 1 });
  await client.post('/a', { x: 1 }, 'mine');
  await client.get('/a');
  expect(seen.map((r) => r.headers.get('authorization'))).toEqual(Array(3).fill('Bearer agent_x'));
  expect(seen[0]!.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
  expect(seen[1]!.headers.get('idempotency-key')).toBe('mine');
  expect(seen[2]!.headers.get('idempotency-key')).toBeNull();
});

test('a refused payment is an answer that names its rule', async () => {
  const error = { code: 'rule_violation', message: 'No.', rule_violation: 'upi.per_txn_cap' };
  const paid = await clientAnswering(422, { result: 'FAILURE', error }).pay('/upi/ReqPay', {});
  expect(paid.error?.rule_violation).toBe('upi.per_txn_cap');
});

test('other refusals are errors, including answers that are not JSON', async () => {
  const refused = { error: { code: 'forbidden', message: 'Not you.' } };
  await expect(clientAnswering(403, refused).pay('/x', {})).rejects.toThrow('Not you.');
  await expect(clientAnswering(502, '<html>').get('/x')).rejects.toBeInstanceOf(SwitchError);
});

test('events survive being cut anywhere, including inside a character', async () => {
  const text = ': connected\r\n\r\ndata: {"id":1,"type":"₹"}\r\nid: 1\r\n\r\ndata: {"id":2}\n\n';
  const bytes = new TextEncoder().encode(text);
  for (const size of [1, 2, 7, bytes.length]) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
        controller.close();
      },
    });
    const events = [];
    for await (const event of parseEvents(stream)) events.push(event);
    expect(events).toEqual([{ id: 1, type: '₹' }, { id: 2 }]);
  }
});

test('rupees use Indian grouping', () => {
  expect(rupees(1_23_456_50)).toBe('₹1,23,456.50');
  expect(rupees(5_000_00)).toBe('₹5,000');
});
