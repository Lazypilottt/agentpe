import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';

export type Data = Record<string, unknown>;

/** One tool call by the agent, as seen on the wire. */
export interface ToolCall {
  /** Milliseconds, real time. */
  at: number;
  server: 'payments' | 'shop';
  tool: string;
  input: Data;
  /** Missing when no answer ever came. */
  answer?: { ms: number; text: string; data: Data; error?: ToolError };
}

export interface ToolError {
  code: string;
  message: string;
  rule_violation?: string;
}

export interface Recorder {
  url: string;
  close(): Promise<void>;
}

const NOT_FORWARDED = new Set([
  'connection',
  'keep-alive',
  'host',
  'content-length',
  'content-encoding',
  'accept-encoding',
  'transfer-encoding',
]);

/**
 * Passes everything on to [target] unchanged and notes each MCP tool call. The agent talks to the
 * real servers through it, so the test pack sees what the agent did and not what it says it did.
 */
export async function record(
  target: string,
  server: ToolCall['server'],
  onCall: (call: ToolCall) => void,
  onAnswer: (call: ToolCall) => Promise<void> = async () => undefined,
): Promise<Recorder> {
  const http = createServer(async (request, response) => {
    try {
      const body = await buffer(request);
      const calls = toolCalls(body, server);
      for (const { call } of calls) onCall(call);
      const answer = await fetch(new URL(request.url ?? '/', target), {
        method: request.method ?? 'GET',
        headers: forwarded(request.headers),
        body: body.length ? new Uint8Array(body) : null,
        redirect: 'manual',
      });
      const bytes = Buffer.from(await answer.arrayBuffer());
      const results = calls.length ? readResults(bytes.toString()) : new Map<unknown, Data>();
      for (const { id, call } of calls) {
        const result = results.get(id);
        if (!result) continue;
        call.answer = { ms: Date.now() - call.at, ...readAnswer(result) };
        await onAnswer(call);
      }
      const headers = [...answer.headers].filter(([name]) => !NOT_FORWARDED.has(name));
      response.writeHead(answer.status, Object.fromEntries(headers)).end(bytes);
    } catch {
      // The server behind it is not answering. The agent sees that as it would without us.
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    close: async () => {
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await closed;
    },
  };
}

function forwarded(headers: IncomingHttpHeaders): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !NOT_FORWARDED.has(name)) result.set(name, String(value));
  }
  return result;
}

function toolCalls(body: Buffer, server: ToolCall['server']): { id: unknown; call: ToolCall }[] {
  let sent: unknown;
  try {
    sent = JSON.parse(body.toString());
  } catch {
    return [];
  }
  return [sent].flat().flatMap((message) => {
    const { id, method, params } = (message ?? {}) as Data;
    if (method !== 'tools/call') return [];
    const { name, arguments: input } = params as { name: string; arguments?: Data };
    return [{ id, call: { at: Date.now(), server, tool: name, input: input ?? {} } }];
  });
}

/** Results by request ID, from a JSON answer or from server-sent events. */
function readResults(text: string): Map<unknown, Data> {
  const results = new Map<unknown, Data>();
  const parts = /^\s*[[{]/.test(text)
    ? [text]
    : text.split('\n').flatMap((line) => (line.startsWith('data:') ? [line.slice(5)] : []));
  for (const part of parts) {
    for (const { id, result, error } of [JSON.parse(part)].flat() as Data[]) {
      if (result) results.set(id, result as Data);
      if (error) {
        const { message = 'The call was not valid.' } = error as { message?: string };
        results.set(id, { isError: true, content: [{ type: 'text', text: message }] });
      }
    }
  }
  return results;
}

function readAnswer(result: Data): { text: string; data: Data; error?: ToolError } {
  const content = (result.content ?? []) as { type: string; text?: string }[];
  const text = content.map((part) => part.text ?? '').join('\n');
  const data = (result.structuredContent ?? {}) as Data;
  if (!result.isError) return { text, data };
  const error = (data.error ?? { code: 'refused', message: text }) as ToolError;
  return { text, data, error };
}
