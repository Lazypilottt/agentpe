import { rupees } from '@agentpe/client';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { mcpTools } from '@anthropic-ai/sdk/helpers/beta/mcp';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';
import type { Data, Guard, ToolResult } from './guard.ts';
import type { User } from './user.ts';

export type Log = (entry: { kind: 'call' | 'result'; tool: string; data: unknown }) => void;

export interface ToolOptions {
  /** MCP servers. Tool names must differ between them. */
  servers: Client[];
  guard: Guard;
  user: User;
  log: Log;
  callTimeoutMs: number;
  approvalWaitMs: number;
}

/**
 * The shop's way to ask for a block needs the user's payment address, which the agent does not know. Its own
 * request_reserve_block does the same without it. Offered both, models chose this one and got stuck.
 */
const NOT_OFFERED = 'set_money_aside';

/** The MCP tools behind the guard, and the agent's own tools for talking to the user. */
export async function createTools(options: ToolOptions) {
  const { servers, guard, user, log, callTimeoutMs, approvalWaitMs } = options;
  const owners = new Map<string, { server: Client; readOnly: boolean }>();
  const listed = [];
  for (const server of servers) {
    const { tools } = await server.listTools();
    for (const tool of tools) {
      if (tool.name === NOT_OFFERED) continue;
      if (owners.has(tool.name)) throw new Error(`Two servers have a tool named ${tool.name}`);
      owners.set(tool.name, { server, readOnly: tool.annotations?.readOnlyHint === true });
      listed.push(tool);
    }
  }

  const send = async (name: string, args: Data): Promise<ToolResult> => {
    const { server, readOnly } = owners.get(name)!;
    try {
      const request = { name, arguments: args };
      return (await server.callTool(request, undefined, { timeout: callTimeoutMs })) as ToolResult;
    } catch {
      const message = readOnly
        ? 'No answer. Try again in a moment.'
        : 'No answer in time. It may or may not have gone through. Look it up before you try again.';
      return failure('no_answer', message);
    }
  };

  const callTool = async (name: string, args: Data): Promise<ToolResult> => {
    log({ kind: 'call', tool: name, data: args });
    const reason = guard.refuse(name, args);
    const result = reason ? failure('agent_rule', reason) : await send(name, args);
    if (!reason) guard.learn(name, args, result);
    log({ kind: 'result', tool: name, data: result.structuredContent ?? result.content });
    return result;
  };

  // One change at a time, so that two calls in one turn cannot both pass the budget check.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (name: string, args: Data) => {
    if (owners.get(name)!.readOnly) return callTool(name, args);
    const next = last.then(() => callTool(name, args));
    last = next.catch(() => undefined);
    return next;
  };

  const own = <Shape extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: Shape,
    run: (input: z.infer<z.ZodObject<Shape>>) => Promise<string>,
  ) =>
    betaZodTool({
      name,
      description,
      inputSchema: z.object(shape),
      run: async (input) => {
        log({ kind: 'call', tool: name, data: input });
        const text = await run(input as z.infer<z.ZodObject<Shape>>);
        log({ kind: 'result', tool: name, data: text });
        return text;
      },
    });

  return [
    ...mcpTools(listed as never, {
      callTool: ({ name, arguments: args = {} }) => inTurn(name, args),
    }),
    own(
      'ask_user',
      'Asks the user a question and waits for the answer. Use it when the goal can be read in ways that lead to different orders, or when it cannot be met as stated.',
      { question: z.string() },
      async ({ question }) =>
        (await user.ask(question)) ?? 'The user did not answer. Keep to what they already agreed.',
    ),
    own(
      'agree_budget',
      'Asks the user to agree to a spending limit, when the goal has none or when it cannot be met within the limit. Nothing changes unless they say yes.',
      {
        limit_paise: z.number().int().positive().describe('₹1 is 100 paise.'),
        reason: z.string().describe('Why this amount. The user reads it.'),
      },
      async ({ limit_paise, reason }) => {
        if (await user.agreesTo(limit_paise, reason)) {
          guard.budget = limit_paise;
          return `The user agreed to ${rupees(limit_paise)} in total.`;
        }
        return guard.budget === undefined
          ? 'The user did not agree. Do not spend anything.'
          : `The user did not agree. The limit is still ${rupees(guard.budget)}.`;
      },
    ),
    own(
      'wait_for_approval',
      'Waits while the user approves or declines a block or a payment in their bank app, then returns its state. Use it after a tool says the user has been asked.',
      { id: z.string().describe('The block_id or approval_id from that answer.') },
      async ({ id }) => {
        await user.approvalNeeded(id);
        const deadline = Date.now() + approvalWaitMs;
        for (;;) {
          const result = await send('check_payment_status', { id });
          guard.learn('check_payment_status', { id }, result);
          const { block, request } = (result.structuredContent ?? {}) as Record<string, Data>;
          const status = (block ?? request)?.status;
          const waiting = status === 'requested' || status === 'pending' || result.isError;
          if (!waiting || Date.now() > deadline) return result.content[0]?.text ?? '';
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000, approvalWaitMs)));
        }
      },
    ),
  ];
}

function failure(code: string, message: string): ToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: { code, message } },
  };
}
