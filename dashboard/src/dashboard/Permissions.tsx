import type { Block, Delegation, Mandate } from '@agentpe/client';
import type { ReactNode } from 'react';
import { PROFILE, formatShort, rupees, words } from '../format.ts';
import { useLive } from '../live.tsx';
import { Meter, Status } from '../ui.tsx';

/** What everyone in the sandbox has allowed: blocks, delegations and mandates. */
export function Permissions() {
  const { data: blocks } = useLive<Block[]>('/reserve/blocks');
  const { data: delegations } = useLive<Delegation[]>('/circle/delegations');
  const { data: mandates } = useLive<Mandate[]>('/autopay/mandates');
  return (
    <section>
      <h1>Permissions</h1>
      <Table
        title="Reserve Pay blocks"
        empty="No blocks yet."
        head={['Payer', 'Merchant', 'Used', 'Ends (IST)', 'Status']}
        rows={blocks?.map((block) => ({
          id: block.id,
          cells: [
            block.payer_vpa,
            block.merchant_vpa,
            <Meter
              used={block.used_paise}
              of={block.amount_paise}
              label={`${rupees(block.used_paise)} of ${rupees(block.amount_paise)}`}
            />,
            formatShort(block.ended_at ?? block.expires_at),
            <Status value={block.status} />,
          ],
        }))}
      />
      <Table
        title="UPI Circle delegations"
        empty="No delegations yet."
        head={['Primary user', 'Given to', 'Mode', 'This month', 'Status']}
        rows={delegations?.map((delegation) => ({
          id: delegation.id,
          cells: [
            delegation.primary_vpa,
            `${delegation.secondary_name} (${PROFILE[delegation.secondary_type]})`,
            words(delegation.mode),
            <Usage delegation={delegation} />,
            <Status value={delegation.status} />,
          ],
        }))}
      />
      <Table
        title="AutoPay mandates"
        empty="No mandates yet."
        head={['Payer', 'Merchant', 'Amount', 'Next debit (IST)', 'Status']}
        rows={mandates?.map((mandate) => ({
          id: mandate.id,
          cells: [
            mandate.payer_vpa,
            mandate.merchant_vpa,
            `${rupees(mandate.next_amount_paise)} ${mandate.frequency}`,
            mandate.next_due_at ? formatShort(mandate.next_due_at) : '–',
            <Status value={mandate.status} />,
          ],
        }))}
      />
    </section>
  );
}

export function Usage({ delegation }: { delegation: Delegation }) {
  const { used_this_month_paise: used, monthly_limit_paise: limit } = delegation;
  if (!limit) return <>{rupees(used)} used, no monthly limit</>;
  return <Meter used={used} of={limit} label={`${rupees(used)} of ${rupees(limit)}`} />;
}

export function Table(props: {
  title: string;
  empty: string;
  head: string[];
  rows: { id: string; cells: ReactNode[] }[] | undefined;
}) {
  const { title, empty, head, rows } = props;
  return (
    <>
      <h2>{title}</h2>
      {rows?.length === 0 && <p className="empty">{empty}</p>}
      {rows && rows.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {head.map((name) => (
                  <th key={name}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, cells }) => (
                <tr key={id}>
                  {cells.map((cell, index) => (
                    <td key={index}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
