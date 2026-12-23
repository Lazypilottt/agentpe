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
 * Plays the model in tests, so the whole agent runs without an API key: the script gets the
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
      const calls = (turn.call ?? []).map(([name, input]) => ({
        type: 'tool_use',
        id: `toolu_${++count}`,
        name,
        input,
      }));
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          id: `msg_${++count}`,
          type: 'message',
          role: 'assistant',
          model: params.model,
          content: turn.report ? [{ type: 'text', text: turn.report }] : calls,
          stop_reason: turn.stop ?? (calls.length ? 'tool_use' : 'end_turn'),
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      );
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
