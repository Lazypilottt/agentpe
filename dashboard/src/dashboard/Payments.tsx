import type { FiredFault, Journal, SwitchEvent, Transaction } from '@agentpe/client';
import { formatFault, formatKind, formatShort, formatTime, rupees, words } from '../format.ts';
import { useLive } from '../live.tsx';
import { Link, useQuery } from '../router.tsx';
import { Refusal, Status } from '../ui.tsx';
import { Entries } from './Ledger.tsx';

export function Payments() {
  const { data: transactions, error } = useLive<Transaction[]>('/transactions?limit=100');
  const selected = useQuery('txn');
  return (
    <div className="split">
      <section>
        <h1>Payments</h1>
        {error && <p role="alert">{error}</p>}
        {transactions?.length === 0 && (
          <p className="empty">
            No payments yet. <Link to="/bank">Open the bank app</Link> or call the API, and they
            appear here as they happen.
          </p>
        )}
        {transactions && transactions.length > 0 && (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Type</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="number">Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((txn) => (
                  <tr key={txn.id} aria-selected={txn.id === selected}>
                    <td>
                      <Link to={`/?txn=${txn.id}`}>{formatShort(txn.created_at)}</Link>
                    </td>
                    <td>{formatKind(txn.kind)}</td>
                    <td>{txn.payer_vpa}</td>
                    <td>{txn.payee_vpa}</td>
                    <td className="number">{rupees(txn.amount_paise)}</td>
                    <td>
                      <Status value={txn.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <aside aria-label="Payment details" className={selected ? 'chosen' : ''}>
        {selected ? (
          <Details id={selected} />
        ) : (
          <p className="empty">Choose a payment to see its timeline.</p>
        )}
      </aside>
    </div>
  );
}

function Details({ id }: { id: string }) {
  const { data: txn, error } = useLive<Transaction>(`/transactions/${id}`);
  const { data: events } = useLive<SwitchEvent[]>(`/transactions/${id}/events`);
  const { data: journals } = useLive<Journal[]>(`/transactions/${id}/journals`);
  if (error) return <p role="alert">{error}</p>;
  if (!txn) return null;
  return (
    <>
      <h2 className="figure">{rupees(txn.amount_paise)}</h2>
      <p>
        <Status value={txn.status} />
      </p>
      {txn.failure && <Refusal failure={txn.failure} />}
      <dl>
        {txn.liability && (
          <>
            <dt>Liability</dt>
            <dd>{words(txn.liability)}</dd>
          </>
        )}
        <dt>Payment ID</dt>
        <dd>
          <code>{txn.id}</code>
        </dd>
        <dt>Type</dt>
        <dd>{formatKind(txn.kind)}</dd>
        <dt>From</dt>
        <dd>{txn.payer_vpa}</dd>
        <dt>To</dt>
        <dd>{txn.payee_vpa}</dd>
        <dt>Started by</dt>
        <dd>{words(txn.initiated_by)}</dd>
        {txn.source_type !== 'account' && (
          <>
            <dt>{words(txn.source_type)}</dt>
            <dd>
              <code>{txn.source_id}</code>
            </dd>
          </>
        )}
        {txn.client_ref && (
          <>
            <dt>Reference</dt>
            <dd>
              <code>{txn.client_ref}</code>
            </dd>
          </>
        )}
        {txn.note && (
          <>
            <dt>Note</dt>
            <dd>{txn.note}</dd>
          </>
        )}
        {txn.original_txn_id && (
          <>
            <dt>Refund of</dt>
            <dd>
              <Link to={`/?txn=${txn.original_txn_id}`}>
                <code>{txn.original_txn_id}</code>
              </Link>
            </dd>
          </>
        )}
        {txn.refunded_paise > 0 && (
          <>
            <dt>Refunded</dt>
            <dd>{rupees(txn.refunded_paise)}</dd>
          </>
        )}
      </dl>
      <h3>Timeline</h3>
      <ol className="timeline">
        {events?.map((event) => (
          <li key={event.id} className={isFault(event) ? 'fault' : undefined}>
            <time>{formatTime(event.at)}</time>
            <span>
              {isFault(event) && <strong>Injected fault: </strong>}
              {describe(event)}
            </span>
            <code>{event.type}</code>
          </li>
        ))}
      </ol>
      <h3>Ledger entries</h3>
      {journals?.length === 0 && <p className="muted">No money moved.</p>}
      {journals?.map((journal) => (
        <Entries key={journal.id} journal={journal} />
      ))}
    </>
  );
}

const STORY: Record<string, string> = {
  'transaction.created': 'The switch received the payment',
  'transaction.pending': 'The money left the payer and is on its way',
  'transaction.success': 'The payee was paid',
  'transaction.late_success': 'The payee was paid, after a delay',
  'transaction.failed': 'The payment was refused and no money moved',
  'transaction.reversed': 'The money went back to the payer',
  'approval.approved': 'The user approved the request',
  'collect.approved': 'The user approved the collect request',
  'mandate_debit.executed': 'The AutoPay date came',
};

const isFault = (event: SwitchEvent) => event.type.startsWith('chaos.');

const describe = (event: SwitchEvent) =>
  isFault(event)
    ? formatFault(event.data as unknown as FiredFault)
    : (STORY[event.type] ?? words(event.type.replaceAll('.', ' ')));
