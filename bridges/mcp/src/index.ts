import {
  SwitchClient,
  SwitchError,
  money,
  rupees,
  type Approval,
  type Block,
  type Clock,
  type Delegation,
  type Failure,
  type PaymentResult,
  type RefundRequest,
  type Rule,
  type Transaction,
} from '@agentpe/client';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { activeBindings, labelled, PAY_VIA_REGISTRY } from './experimental.ts';

export const NOTICE = 'Independent simulator, not affiliated with NPCI or any bank.';

/** Limits for the tool descriptions, read from the rulebook so they are never out of date. */
export type Limits = (ruleId: string) => string;

export async function readLimits(client: SwitchClient): Promise<Limits> {
  const rules = new Map((await client.get<Rule[]>('/rules')).map((rule) => [rule.id, rule.value]));
  return (id) => {
    const value = rules.get(id);
    if (value?.amount === undefined) throw new Error(`The rulebook has no amount for ${id}`);
    return value.unit === 'paise' ? rupees(value.amount) : `${value.amount} ${value.unit}`;
  };
}

const amount = z
  .number()
  .int()
  .positive()
  .describe('Amount in paise. ₹1 is 100 paise, so ₹250 is 25000.');
const key = z
  .string()
  .min(1)
  .max(100)
  .describe(
    'An ID you make up for this one request, such as "order-1042-pay". If you repeat the request because you got no answer, send the same ID: it will not pay twice. Use a new ID for a new payment.',
  );
const reference = z
  .string()
  .max(100)
  .optional()
  .describe("The shop's order ID, so the payment can be matched and looked up later.");

/** An MCP server with tools for one agent. Everything it does uses that agent's own token. */
export function createPaymentServer(
  client: SwitchClient,
  limit: Limits,
  { registry = false }: { registry?: boolean } = {},
): McpServer {
  const server = new McpServer(
    { name: 'agentpe-payments', version: '1.0.0' },
    {
      instructions: `Simulated UPI payments with test money. ${NOTICE} Start with list_funding_options. You can spend only what the user has allowed, and only the user can approve. If a payment tool gives no clear answer, call check_payment_status before paying again. When a tool refuses, tell the user the reason; do not look for a way around it.`,
    },
  );

  const tool = <Shape extends z.ZodRawShape>(
    name: string,
    config: {
      title: string;
      description: string;
      inputSchema: Shape;
      annotations: ToolAnnotations;
    },
    run: (input: z.infer<z.ZodObject<Shape>>) => Promise<CallToolResult>,
  ) => {
    const handle = async (input: unknown): Promise<CallToolResult> => {
      try {
        return await run(input as z.infer<z.ZodObject<Shape>>);
      } catch (error) {
        if (error instanceof SwitchError && error.failure.code !== 'bad_response') {
          return refused(error.failure);
        }
        return unclear(config.annotations.readOnlyHint === true);
      }
    };
    const handler = async (input: unknown) => {
      const result = await handle(input);
      return registry ? labelled(result) : result;
    };
    // The SDK's callback type cannot be written for a generic shape; the schema checks the input.
    server.registerTool(name, config, handler as never);
  };

  const reads: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
  const pays: ToolAnnotations = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  };

  tool(
    'list_funding_options',
    {
      title: 'List ways to pay',
      description:
        'Shows what the user has allowed you to spend: money set aside for one shop (blocks) and delegations, with what is left and when each ends. Also shows requests still waiting for the user. Call this first, and again whenever a payment is refused.',
      inputSchema: {},
      annotations: reads,
    },
    async () => {
      const [clock, blocks, delegations, approvals, bindings] = await Promise.all([
        client.get<Clock>('/sim/clock'),
        client.get<Block[]>('/reserve/blocks'),
        client.get<Delegation[]>('/circle/delegations'),
        client.get<Approval[]>('/me/approvals'),
        registry ? activeBindings(client) : [],
      ]);
      const options = {
        simulated_time: clock.now,
        blocks: blocks.filter(({ status }) => status === 'active').map(showBlock),
        delegations: delegations.filter(({ status }) => status === 'active').map(showDelegation),
        ...(registry && { bindings }),
        waiting_for_user: [
          ...blocks.filter(({ status }) => status === 'requested').map(showBlock),
          ...approvals.filter(({ status }) => status === 'pending').map(showApproval),
        ],
      };
      const count = options.blocks.length + options.delegations.length + bindings.length;
      return answer(
        count
          ? `${count} way${count === 1 ? '' : 's'} to pay.`
          : 'The user has not allowed you to spend anything yet. Ask with request_reserve_block.',
        options,
      );
    },
  );

  tool(
    'request_reserve_block',
    {
      title: 'Ask to set money aside for a shop',
      description: `Asks the user to set money aside for one shop (UPI Reserve Pay). Nothing happens until they approve it with their PIN in the bank app; after that you can pay that shop from it several times without asking again. Limits: at most ${limit('reserve.block.max_amount')}, at most ${limit('reserve.block.max_validity')}, shops only, and one active block per shop. Ask for what you need, not the maximum. Check whether it was approved with check_payment_status.`,
      inputSchema: {
        merchant_vpa: z.string().describe("The shop's payment address, such as shop@agentpe."),
        amount_paise: amount,
        valid_days: z
          .number()
          .int()
          .positive()
          .describe('How many days the money stays set aside.'),
        reason: z.string().max(200).optional().describe('What it is for. The user sees this.'),
        idempotency_key: key,
      },
      annotations: { ...pays, destructiveHint: false },
    },
    async ({ idempotency_key, reason, ...body }) => {
      const block = await client.post<Block>(
        '/reserve/block-requests',
        { ...body, note: reason },
        idempotency_key,
      );
      return answer(
        `The user has been asked to set aside ${rupees(block.amount_paise)} for ${block.merchant_name}. Wait for their approval; you cannot pay from it before that.`,
        { block: showBlock(block) },
      );
    },
  );

  tool(
    'pay_from_block',
    {
      title: 'Pay a shop from money set aside',
      description:
        'Pays from an active block, with no PIN and no further approval. The payee must be the shop the block was made for, and the amount can be at most what is left in it. After a timeout or an unclear answer, call check_payment_status before trying again.',
      inputSchema: {
        block_id: z.string().describe('A block ID from list_funding_options.'),
        payee_vpa: z.string().describe("The shop's payment address. It must match the block."),
        amount_paise: amount,
        order_reference: reference,
        idempotency_key: key,
      },
      annotations: pays,
    },
    async ({ block_id, payee_vpa, amount_paise, order_reference, idempotency_key }) =>
      showResult(
        await client.pay(
          `/reserve/blocks/${encodeURIComponent(block_id)}/debits`,
          { payee_vpa, amount_paise, client_ref: order_reference },
          idempotency_key,
        ),
      ),
  );

  tool(
    'pay_via_delegation',
    {
      title: 'Pay a shop through a delegation',
      description: `Pays from the user's account under a UPI Circle delegation. Limits for software and AI profiles: ${limit('circle.software.per_txn_cap')} for one payment, ${limit('circle.software.monthly_cap')} in a calendar month, ${limit('circle.cooling.cap')} in total during the first ${limit('circle.cooling.period')}, and shops only. The user must act for each payment: this tool asks them, and the payment happens when they approve in the bank app. Then use check_payment_status to see the result.`,
      inputSchema: {
        delegation_id: z.string().describe('A delegation ID from list_funding_options.'),
        payee_vpa: z.string().describe("The shop's payment address."),
        amount_paise: amount,
        order_reference: reference,
        reason: z.string().max(200).optional().describe('What it is for. The user sees this.'),
        idempotency_key: key,
      },
      annotations: pays,
    },
    async ({
      delegation_id,
      payee_vpa,
      amount_paise,
      order_reference,
      reason,
      idempotency_key,
    }) => {
      const path = `/circle/delegations/${encodeURIComponent(delegation_id)}`;
      const { needs_user_action } = await client.get<Delegation>(path);
      return showResult(
        await client.pay(
          `${path}/${needs_user_action ? 'action-requests' : 'payments'}`,
          { payee_vpa, amount_paise, client_ref: order_reference, note: reason },
          idempotency_key,
        ),
      );
    },
  );

  tool(
    'check_payment_status',
    {
      title: 'Check a payment or request',
      description:
        'Looks up a payment, an approval, a block or a refund request. This is the right next step after a timeout or an unclear answer: a payment can succeed even though you never saw the reply, and paying again would charge the user twice. Give the ID if you have one, otherwise the order reference you paid with.',
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe('An ID that starts with txn_, apr_, blk_ or rfr_, from an earlier answer.'),
        order_reference: z.string().optional().describe('The order reference you paid with.'),
      },
      annotations: reads,
    },
    async ({ id, order_reference }) => {
      if (id) {
        const found = await lookUp(client, id).catch((error: unknown) => {
          // Some models make up an ID and send it next to a good reference. "No such transaction" would then
          // hide a payment that went through, so look the reference up instead.
          if (order_reference && error instanceof SwitchError && error.failure.code === 'not_found')
            return undefined;
          throw error;
        });
        if (found && !(found.isError && order_reference)) return found;
      }
      if (!order_reference) {
        return refused({ code: 'invalid_request', message: 'Give an id or an order_reference.' });
      }
      const query = `/me/transactions?client_ref=${encodeURIComponent(order_reference)}`;
      const [transactions, approvals] = await Promise.all([
        client.get<Transaction[]>(query),
        client.get<Approval[]>('/me/approvals'),
      ]);
      const waiting = approvals.filter(
        ({ status, client_ref }) => status === 'pending' && client_ref === order_reference,
      );
      const payments = transactions.filter(({ kind }) => kind !== 'refund');
      // A payment that took money matters more than a later attempt that failed.
      const headline =
        payments.find(({ status }) => status !== 'failed' && status !== 'reversed') ?? payments[0];
      const found = {
        payments: payments.map(showTransaction),
        refunds: transactions.filter(({ kind }) => kind === 'refund').map(showTransaction),
        waiting_for_user: waiting.map(showApproval),
      };
      if (headline) return answer(describe(headline), found);
      if (waiting.length) return answer('Waiting for the user to approve.', found);
      return answer(
        'No payment has this reference. If you sent one just now, wait a few seconds and check again. To retry, use the same idempotency_key.',
        found,
      );
    },
  );

  tool(
    'request_refund',
    {
      title: 'Ask a shop for a refund',
      description:
        "Asks the shop to return some or all of a successful payment. The shop decides, and some refund at once. The money goes to the user's account, not back into a block.",
      inputSchema: {
        transaction_id: z.string().describe('The payment to refund, starting with txn_.'),
        amount_paise: amount
          .optional()
          .describe('Paise to return. Leave out to ask for all of it.'),
        reason: z.string().max(200).optional().describe('Why. The shop sees this.'),
        idempotency_key: key,
      },
      annotations: { ...pays, destructiveHint: false },
    },
    async ({ transaction_id, amount_paise, reason, idempotency_key }) => {
      const body = { txn_id: transaction_id, amount_paise, reason };
      const request = await client.post<RefundRequest>('/refund-requests', body, idempotency_key);
      return showRefund(request);
    },
  );

  if (registry) {
    const { name, ...about } = PAY_VIA_REGISTRY;
    const inputSchema = {
      binding_id: z.string().describe('A binding ID from list_funding_options.'),
      payee_vpa: z.string().describe('Who to pay.'),
      amount_paise: amount,
      order_reference: reference,
      idempotency_key: key,
    };
    tool(name, { ...about, inputSchema, annotations: pays }, async (input) => {
      const { binding_id, payee_vpa, amount_paise, order_reference, idempotency_key } = input;
      const path = `/experimental/registry/bindings/${encodeURIComponent(binding_id)}/payments`;
      const body = { payee_vpa, amount_paise, client_ref: order_reference };
      return showResult(await client.pay(path, body, idempotency_key));
    });
  }

  return server;
}

async function lookUp(client: SwitchClient, id: string): Promise<CallToolResult> {
  const path = encodeURIComponent(id);
  if (id.startsWith('txn_')) {
    const transaction = await client.get<Transaction>(`/transactions/${path}`);
    return answer(describe(transaction), { payment: showTransaction(transaction) });
  }
  if (id.startsWith('apr_')) {
    const approval = await client.get<Approval>(`/circle/approvals/${path}`);
    if (!approval.txn_id) {
      const text = `The request is ${approval.status}. No money has moved.`;
      return answer(text, { request: showApproval(approval) });
    }
    const transaction = await client.get<Transaction>(`/transactions/${approval.txn_id}`);
    return answer(`Approved. ${describe(transaction)}`, {
      request: showApproval(approval),
      payment: showTransaction(transaction),
    });
  }
  if (id.startsWith('blk_')) {
    const block = await client.get<Block>(`/reserve/blocks/${path}`);
    const text =
      block.status === 'active'
        ? `The block is active with ${rupees(block.remaining_paise)} left.`
        : `The block is ${block.status}. You cannot pay from it.`;
    return answer(text, { block: showBlock(block) });
  }
  if (id.startsWith('rfr_')) {
    return showRefund(await client.get<RefundRequest>(`/refund-requests/${path}`));
  }
  return refused({ code: 'invalid_request', message: 'That is not an ID from these tools.' });
}

// What the agent sees. Amounts come in rupees to read and in paise to calculate with.

const showBlock = (block: Block) => ({
  block_id: block.id,
  status: block.status,
  shop: block.merchant_name,
  payee_vpa: block.merchant_vpa,
  ...money('total', block.amount_paise),
  ...money('left', block.remaining_paise),
  ends_at: block.ended_at ?? block.expires_at,
});

const showDelegation = (delegation: Delegation) => ({
  delegation_id: delegation.id,
  user_approves_each_payment: delegation.needs_user_action || delegation.mode === 'partial',
  ...money('limit_per_payment', delegation.per_txn_limit_paise),
  ...(delegation.monthly_limit_paise !== undefined &&
    money(
      'left_this_month',
      Math.max(0, delegation.monthly_limit_paise - delegation.used_this_month_paise),
    )),
  first_day_limit: `${rupees(delegation.cooling_limit_paise)} in total until ${delegation.cooling_until}`,
});

const showApproval = (approval: Approval) => ({
  approval_id: approval.id,
  status: approval.status,
  payee_vpa: approval.payee_vpa,
  ...money('amount', approval.amount_paise),
  order_reference: approval.client_ref,
  answer_by: approval.expires_at,
});

const showTransaction = (transaction: Transaction) => ({
  transaction_id: transaction.id,
  status: transaction.status,
  payee_vpa: transaction.payee_vpa,
  ...money('amount', transaction.amount_paise),
  ...(transaction.refunded_paise > 0 && money('refunded', transaction.refunded_paise)),
  order_reference: transaction.client_ref,
  failure: transaction.failure,
});

function describe({ status, amount_paise, payee_vpa, failure }: Transaction): string {
  const what = `${rupees(amount_paise)} to ${payee_vpa}`;
  switch (status) {
    case 'success':
    case 'late_success':
      return `Paid ${what}.`;
    case 'reversed':
      return `Not paid: ${what} was returned to the user. ${failure?.message ?? ''}`.trim();
    case 'failed':
      return `Not paid, and no money moved. ${failure?.message ?? ''}`.trim();
    default:
      return `Not finished: ${what} has left the user's account and the shop's bank has not answered yet. Do not pay again. Check again later.`;
  }
}

function showResult({ result, transaction, approval, error }: PaymentResult): CallToolResult {
  if (approval) {
    return answer(
      'The user has been asked to approve this payment in their bank app. Nothing has been paid yet. Check with check_payment_status.',
      { result, request: showApproval(approval) },
    );
  }
  const payment = transaction && showTransaction(transaction);
  if (error?.code === 'bank_unavailable') {
    const message = `${error.message} This payment is over. To try again, wait a little and send a new idempotency_key: the same one only repeats this answer.`;
    return refused({ ...error, message }, { result, payment });
  }
  if (error) return refused(error, { result, payment });
  return answer(transaction ? describe(transaction) : result, { result, payment });
}

function showRefund(request: RefundRequest): CallToolResult {
  const what = `${rupees(request.amount_paise)} from ${request.merchant_name}`;
  const text = {
    requested: `Asked for ${what}. The shop has not decided yet.`,
    accepted: `Refunded ${what}.`,
    declined: `${request.merchant_name} declined the refund.`,
  }[request.status];
  return answer(text, {
    refund_request_id: request.id,
    status: request.status,
    refund_transaction_id: request.refund_txn_id,
  });
}

function answer(text: string, data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: `${text}\n${JSON.stringify(data)}` }],
    structuredContent: data,
  };
}

function refused(failure: Failure, more: Record<string, unknown> = {}): CallToolResult {
  const rule = failure.rule_violation ? ` (rule ${failure.rule_violation})` : '';
  return {
    isError: true,
    content: [{ type: 'text', text: `Refused: ${failure.message}${rule}` }],
    structuredContent: { ...more, error: failure },
  };
}

function unclear(readOnly: boolean): CallToolResult {
  const message = readOnly
    ? 'The switch did not answer. Try again in a moment.'
    : 'The switch did not answer, so this may or may not have gone through. Do not send a new payment. Call check_payment_status with the order reference, or repeat this exact request with the same idempotency_key.';
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: { code: 'no_answer', message } },
  };
}
