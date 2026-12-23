import type { Approval, Block, Collect, Mandate } from '@agentpe/client';
import type { ReactNode } from 'react';
import { formatShort, rupees } from '../format.ts';
import { useLive, useSwitch } from '../live.tsx';
import { Action } from '../ui.tsx';
import type { Session } from './BankApp.tsx';
import { signUserAction } from './userAction.ts';

/** Everything that needs an answer from the user. */
export function Waiting({ session }: { session: Session }) {
  const { client } = useSwitch();
  const { data: blocks = [] } = useLive<Block[]>('/me/blocks');
  const { data: approvals = [] } = useLive<Approval[]>('/me/approvals');
  const { data: collects = [] } = useLive<Collect[]>('/me/collects');
  const { data: mandates = [] } = useLive<Mandate[]>('/me/mandates');

  const items: ReactNode[] = [
    ...blocks
      .filter((block) => block.status === 'requested')
      .map((block) => (
        <Item
          key={block.id}
          title={`${block.requester_name ?? 'An agent'} wants to set aside ${rupees(block.amount_paise)} for ${block.merchant_name}`}
          detail={`The shop can take money from it for ${block.valid_days} days without asking again. You can stop it at any time.`}
          note={block.note}
          until={block.expires_at}
        >
          <Decline run={() => client.post(`/reserve/blocks/${block.id}/decline`)} />
          <Action
            label="Approve"
            title={`Set aside ${rupees(block.amount_paise)} for ${block.merchant_name}?`}
            pin
            run={(pin) => client.post(`/reserve/blocks/${block.id}/approve`, { pin })}
          />
        </Item>
      )),
    ...approvals
      .filter((approval) => approval.status === 'pending')
      .map((approval) => (
        <Item
          key={approval.id}
          title={`${approval.secondary_name} wants to pay ${rupees(approval.amount_paise)} to ${approval.payee_name}`}
          detail={approval.payee_vpa}
          note={approval.note}
          until={approval.expires_at}
        >
          <Decline run={() => client.post(`/circle/approvals/${approval.id}/decline`)} />
          <Action
            label="Approve"
            title={`Pay ${rupees(approval.amount_paise)} to ${approval.payee_name}?`}
            pin={approval.kind === 'pin'}
            run={async (pin) => {
              const proof =
                approval.kind === 'pin'
                  ? { pin }
                  : { user_action_token: await signUserAction(client, session, approval) };
              return client.pay(`/circle/approvals/${approval.id}/approve`, proof);
            }}
          />
        </Item>
      )),
    ...collects
      .filter((collect) => collect.status === 'pending')
      .map((collect) => (
        <Item
          key={collect.id}
          title={`${collect.payee_vpa} asks you for ${rupees(collect.amount_paise)}`}
          note={collect.note}
          until={collect.expires_at}
        >
          <Decline run={() => client.post(`/upi/collects/${collect.id}/decline`)} />
          <Action
            label="Pay"
            title={`Pay ${rupees(collect.amount_paise)} to ${collect.payee_vpa}?`}
            pin
            run={(pin) => client.pay(`/upi/collects/${collect.id}/approve`, { pin })}
          />
        </Item>
      )),
    ...mandates.flatMap((mandate) =>
      mandate.debits
        .filter(
          ({ status, needs_approval }) =>
            status === 'awaiting_approval' || (status === 'notified' && needs_approval),
        )
        .map((debit) => (
          <Item
            key={debit.id}
            title={`${mandate.merchant_name} will take ${rupees(debit.amount_paise)} on ${formatShort(debit.due_at)}`}
            detail={
              debit.amount_paise > mandate.approval_above_paise
                ? `Debits over ${rupees(mandate.approval_above_paise)} need your approval each time.`
                : `The first debit needs your approval. Later ones up to ${rupees(mandate.approval_above_paise)} do not.`
            }
            until={debit.approve_by}
          >
            <Action
              label="Approve"
              title={`Let ${mandate.merchant_name} take ${rupees(debit.amount_paise)}?`}
              pin
              run={(pin) => client.post(`/autopay/debits/${debit.id}/approve`, { pin })}
            />
          </Item>
        )),
    ),
  ];

  return (
    <section aria-label="Waiting for you" className="waiting">
      <h2>Waiting for you</h2>
      {items.length === 0 ? <p className="empty">Nothing needs your approval.</p> : items}
    </section>
  );
}

function Decline({ run }: { run: () => Promise<unknown> }) {
  return <Action quiet label="Decline" title="Decline this request?" run={run} />;
}

function Item(props: {
  title: string;
  detail?: string;
  note?: string | undefined;
  until: string | undefined;
  children: ReactNode;
}) {
  const { title, detail, note, until, children } = props;
  return (
    <article className="card">
      <h3>{title}</h3>
      {detail && <p>{detail}</p>}
      {/* The note was written by whoever asked, so it is shown as their words. */}
      {note && <p className="muted">Their note: “{note}”</p>}
      {until && <p className="muted">Answer by {formatShort(until)} IST</p>}
      <div className="actions">{children}</div>
    </article>
  );
}
