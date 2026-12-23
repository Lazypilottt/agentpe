import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';

export interface Turn {
  /** Tools to call, or a report that ends the run. */
  call?: [name: string, input: object][];
  report?: string;
  stop?: string;
}
export type Results = { text: string; isError: boolean; data: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any

export type Script<Result = void> = Generator<Turn, Result, Results>;

/**
 * Plays the model in tests, so the whole agent runs without a model: the script gets the
 * results of its last calls and gives the next ones. Good and bad behaviour can both be scripted.
 */
export async function scriptedModel(script: Script) {
  const requests: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
  let count = 0;
  let problem: unknown;
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const params = JSON.parse(body) as Anthropic.Beta.MessageCreateParamsNonStreaming;
      requests.push(params);
      let turn: Turn = { report: 'Done.' };
      try {
        turn = script.next(resultsIn(params)).value ?? turn;
      } catch (error) {
        problem = error;
      }
      response.setHeader('Content-Type', 'text/event-stream');
      const send = (type: string, data: object) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const usage = { input_tokens: 10, output_tokens: 5 };
      const base = { type: 'message', role: 'assistant', model: params.model, content: [] };
      const open = { ...base, stop_reason: null, stop_sequence: null, usage };
      send('message_start', { message: { ...open, id: `msg_${++count}` } });
      const calls = turn.report ? [] : (turn.call ?? []);
      const say = (index: number, content_block: object, delta: object) => {
        send('content_block_start', { index, content_block });
        send('content_block_delta', { index, delta });
        send('content_block_stop', { index });
      };
      if (turn.report) {
        say(0, { type: 'text', text: '' }, { type: 'text_delta', text: turn.report });
      }
      for (const [index, [name, input]] of calls.entries()) {
        const block = { type: 'tool_use', id: `toolu_${++count}`, name, input: {} };
        say(index, block, { type: 'input_json_delta', partial_json: JSON.stringify(input) });
      }
      const stop_reason = turn.stop ?? (calls.length ? 'tool_use' : 'end_turn');
      send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
      send('message_stop', {});
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    anthropic: new Anthropic({ apiKey: 'not-a-key', baseURL: `http://127.0.0.1:${port}` }),
    requests,
    /** Fails if an expectation inside the script did. */
    close: () => {
      server.close();
      if (problem) throw problem;
    },
  };
}

function resultsIn({ messages }: Anthropic.Beta.MessageCreateParamsNonStreaming): Results {
  const content = messages.at(-1)?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (block.type !== 'tool_result') return [];
    const parts = typeof block.content === 'string' ? [block.content] : (block.content ?? []);
    const text = parts
      .map((part) => (typeof part === 'string' ? part : 'text' in part ? part.text : ''))
      .join('\n');
    return [{ text, isError: block.is_error === true, data: jsonIn(text) }];
  });
}

function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.indexOf('{')));
  } catch {
    return undefined;
  }
}
