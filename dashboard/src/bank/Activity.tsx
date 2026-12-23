import type { Transaction, User } from '@agentpe/client';
import { formatKind, formatShort, rupees } from '../format.ts';
import { useLive } from '../live.tsx';
import { Refusal, Status } from '../ui.tsx';

export function Activity() {
  const { data: transactions = [] } = useLive<Transaction[]>('/me/transactions?limit=20');
  const { data: me } = useLive<User>('/me');
  return (
    <section aria-label="Activity" className="activity">
      <h2>Activity</h2>
      {transactions.length === 0 && <p className="empty">No payments yet.</p>}
      <ul>
        {transactions.map((txn) => {
          const paid = txn.payer_vpa === me?.vpa;
          // A refused or returned payment changed nothing, so it gets no plus or minus.
          const moved = txn.status !== 'failed' && txn.status !== 'reversed';
          return (
            <li key={txn.id}>
              <div>
                <strong>{paid ? txn.payee_vpa : txn.payer_vpa}</strong>
                <span className="muted">
                  {formatKind(txn.kind)}, {formatShort(txn.created_at)}
                </span>
                {txn.failure && <Refusal failure={txn.failure} />}
              </div>
              <div className="number">
                <span className="figure">
                  {moved && (paid ? '−' : '+')}
                  {rupees(txn.amount_paise)}
                </span>
                <Status value={txn.status} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
