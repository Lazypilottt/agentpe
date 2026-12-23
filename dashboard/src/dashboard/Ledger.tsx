import type { Journal, LedgerReport } from '@agentpe/client';
import { formatJournal, formatTime, rupees, words } from '../format.ts';
import { useLive } from '../live.tsx';
import { Link } from '../router.tsx';

export function Ledger() {
  const { data: report } = useLive<LedgerReport>('/ledger/verify');
  const { data: journals, error } = useLive<Journal[]>('/ledger/journals?limit=100');
  return (
    <section>
      <h1>Ledger</h1>
      <p>
        Every movement is a set of entries that add up to zero. Nothing here is ever changed or
        deleted.
      </p>
      {error && <p role="alert">{error}</p>}
      {report && (
        <p className={report.balanced ? 'verdict good' : 'verdict bad'} role="status">
          {report.balanced
            ? `✓ The ledger balances: ${report.journals} movements, ${report.entries} entries.`
            : `✕ The ledger does not balance. ${report.problems.join(' ')}`}
        </p>
      )}
      {journals?.map((journal) => (
        <Entries key={journal.id} journal={journal} withTime />
      ))}
    </section>
  );
}

export function Entries({ journal, withTime }: { journal: Journal; withTime?: boolean }) {
  return (
    <table className="journal">
      <caption>
        {formatJournal(journal.kind)}
        {withTime && (
          <>
            {' '}
            <span className="muted">
              #{journal.id}, {formatTime(journal.at)}
            </span>{' '}
            {journal.txn_id && <Link to={`/?txn=${journal.txn_id}`}>Payment</Link>}
          </>
        )}
      </caption>
      <tbody>
        {journal.entries.map((entry, index) => (
          <tr key={index}>
            <td>
              <code>{entry.account_id}</code>
            </td>
            <td>{words(entry.bucket)}</td>
            <td className="number">
              {entry.amount_paise > 0 ? '+' : '−'}
              {rupees(Math.abs(entry.amount_paise))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
