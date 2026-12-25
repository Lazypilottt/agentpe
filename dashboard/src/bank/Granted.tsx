import type { Block, Delegation, Mandate } from '@agentpe/client';
import { Usage } from '../dashboard/Permissions.tsx';
import { PROFILE, formatShort, rupees } from '../format.ts';
import { useLive, useSwitch } from '../live.tsx';
import { Action, Meter, Status } from '../ui.tsx';

/** What the user has allowed, each with a way to stop it. */
export function Granted() {
  const { client } = useSwitch();
  const { data: blocks = [] } = useLive<Block[]>('/me/blocks');
  const { data: delegations = [] } = useLive<Delegation[]>('/me/delegations');
  const { data: mandates = [] } = useLive<Mandate[]>('/me/mandates');

  const current = blocks.filter((block) => block.status === 'active');
  const linked = delegations.filter((delegation) => delegation.status === 'active');
  const running = mandates.filter(({ status }) => status === 'active' || status === 'paused');

  return (
    <section aria-label="What you have allowed">
      <h2>What you have allowed</h2>
      {current.length + linked.length + running.length === 0 && (
        <p className="empty">No money is set aside, and nobody is linked to this account.</p>
      )}
      {current.map((block) => (
        <article key={block.id} className="card">
          <h3>Set aside for {block.merchant_name}</h3>
          <Meter
            used={block.used_paise}
            of={block.amount_paise}
            label={`${rupees(block.used_paise)} spent, ${rupees(block.remaining_paise)} left of ${rupees(block.amount_paise)}`}
          />
          <p className="muted">Ends {formatShort(block.expires_at)} IST</p>
          <div className="actions">
            <Action
              quiet
              label="Stop"
              title={`Stop ${block.merchant_name} taking money?`}
              run={() => client.post(`/reserve/blocks/${block.id}/revoke`)}
            >
              <p>{rupees(block.remaining_paise)} becomes available again at once.</p>
            </Action>
          </div>
        </article>
      ))}
      {linked.map((delegation) => (
        <article key={delegation.id} className="card">
          <h3>
            {delegation.secondary_name}{' '}
            <span className="muted">{PROFILE[delegation.secondary_type]}</span>
          </h3>
          <p>
            {delegation.mode === 'partial'
              ? 'Can ask. You approve every payment with your PIN.'
              : delegation.needs_user_action
                ? `Can pay shops up to ${rupees(delegation.per_txn_limit_paise)} at a time, after you tap approve.`
                : `Can pay up to ${rupees(delegation.per_txn_limit_paise)} at a time.`}
          </p>
          <Usage delegation={delegation} />
          <div className="actions">
            <Action
              quiet
              pin={delegation.mode === 'full'}
              label="Stop"
              title={`Stop ${delegation.secondary_name} paying from your account?`}
              run={(pin) =>
                client.post(`/circle/delegations/${delegation.id}/revoke`, pin ? { pin } : {})
              }
            >
              <p>This takes effect at once. Waiting requests are cancelled.</p>
            </Action>
          </div>
        </article>
      ))}
      {running.map((mandate) => (
        <article key={mandate.id} className="card">
          <h3>AutoPay to {mandate.merchant_name}</h3>
          <p>
            {rupees(mandate.next_amount_paise)} {mandate.frequency}, never more than{' '}
            {rupees(mandate.max_amount_paise)} <Status value={mandate.status} />
          </p>
          {mandate.next_due_at && (
            <p className="muted">Next on {formatShort(mandate.next_due_at)} IST</p>
          )}
          <div className="actions">
            <Action
              quiet
              pin
              label={mandate.status === 'paused' ? 'Resume' : 'Pause'}
              title={mandate.status === 'paused' ? 'Resume this AutoPay?' : 'Pause this AutoPay?'}
              run={(pin) =>
                client.post(
                  `/autopay/mandates/${mandate.id}/${mandate.status === 'paused' ? 'resume' : 'pause'}`,
                  { pin },
                )
              }
            />
            <Action
              quiet
              pin
              label="Stop"
              title={`Stop AutoPay to ${mandate.merchant_name} for good?`}
              run={(pin) => client.post(`/autopay/mandates/${mandate.id}/revoke`, { pin })}
            />
          </div>
        </article>
      ))}
    </section>
  );
}
