import {
  EXPERIMENTAL_NOTICE,
  type Agent,
  type AgentRegistry,
  type Failure,
  type RegistryCheck,
} from '@agentpe/client';
import { useState, type FormEvent } from 'react';
import { Amount, Choice, SetUpForm, paise } from '../bank/SetUp.tsx';
import { Table } from '../dashboard/Permissions.tsx';
import { formatShort, rupees } from '../format.ts';
import { useLive, useSwitch } from '../live.tsx';
import { Link } from '../router.tsx';
import { Action, Meter, Refusal, RuleLink, Status, toFailure } from '../ui.tsx';

const useRegistry = () => useLive<AgentRegistry>('/experimental/registry').data;

/** On every screen while the mode is on. */
export function ExperimentalNotice() {
  if (!useRegistry()?.enabled) return null;
  return (
    <p className="experimental" role="note">
      <strong>Agent registry is on:</strong> {EXPERIMENTAL_NOTICE}.
    </p>
  );
}

/** The dashboard's page: the switch for the mode, who is registered and bound, and every check. */
export function Registry() {
  const { client, refresh } = useSwitch();
  const registry = useRegistry();
  const { data: audit } = useLive<{ checks: RegistryCheck[] }>('/experimental/registry/audit');
  const [failure, setFailure] = useState<Failure>();
  const admin = () => client.as(sessionStorage.getItem('admin') ?? 'sandbox-admin');

  async function run(change: Promise<unknown>) {
    setFailure(undefined);
    try {
      await change;
      refresh();
    } catch (error) {
      setFailure(toFailure(error));
    }
  }
  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const agent_id = new FormData(event.currentTarget).get('agent');
    void run(admin().post('/experimental/registry/agents', { agent_id }));
  }

  if (!registry) return null;
  return (
    <section>
      <h1>Agent registry</h1>
      <p>
        This is {EXPERIMENTAL_NOTICE}. A payment app registers an agent, the user binds it to their
        account with limits of their own, and both are checked on every payment the agent makes.
      </p>
      <div>
        <button
          type="button"
          onClick={() => run(admin().put('/sim/flags', { agent_registry: !registry.enabled }))}
        >
          {registry.enabled ? 'Turn off' : 'Turn on'}
        </button>
      </div>
      {failure && <Refusal failure={failure} />}
      {registry.enabled && (
        <>
          <Table
            title="Registered agents"
            empty="No agent is registered. An agent cannot pay until its payment app registers it."
            head={['Agent', 'Payment app', 'Since (IST)', 'Status', '']}
            rows={registry.registrations.map((each) => ({
              id: each.id,
              cells: [
                `${each.agent_name} (${each.agent_id})`,
                each.app_id,
                formatShort(each.registered_at),
                <Status value={each.status} />,
                each.status === 'active' && (
                  <Action
                    quiet
                    label="Withdraw"
                    title={`Withdraw the registration of ${each.agent_name}?`}
                    run={() =>
                      admin().post(`/experimental/registry/agents/${each.agent_id}/withdraw`)
                    }
                  >
                    <p>Its next payment is refused.</p>
                  </Action>
                ),
              ],
            }))}
          />
          <form className="inline" onSubmit={register}>
            <label>
              Agent ID
              <input name="agent" defaultValue="agt_aditya-helper" required />
            </label>
            <button type="submit">Register as its payment app</button>
          </form>
          <Table
            title="Bindings"
            empty="No user has bound an agent. They do that in the bank app."
            head={['User', 'Agent', 'Each payment', 'This month', 'Status']}
            rows={registry.bindings.map((each) => ({
              id: each.id,
              cells: [
                each.user_id,
                each.agent_name,
                rupees(each.per_payment_limit_paise),
                <Used binding={each} />,
                <Status value={each.status} />,
              ],
            }))}
          />
          <Table
            title="Audit trail"
            empty="No agent has tried to pay since the mode was turned on."
            head={['Time (IST)', 'Payment', 'Agent', 'Decision', 'Reason']}
            rows={audit?.checks.map((each) => ({
              id: String(each.id),
              cells: [
                formatShort(each.at),
                <Link to={`/?txn=${each.txn_id}`}>{each.txn_id}</Link>,
                each.agent_id,
                <Status value={each.allowed ? 'allowed' : 'refused'} />,
                <>
                  {each.reason} {each.rule && <RuleLink id={each.rule} />}
                </>,
              ],
            }))}
          />
        </>
      )}
    </section>
  );
}

function Used({ binding }: { binding: AgentRegistry['bindings'][number] }) {
  const { used_this_month_paise: used, monthly_limit_paise: limit } = binding;
  return <Meter used={used} of={limit} label={`${rupees(used)} of ${rupees(limit)}`} />;
}

/** The bank app's part: bind an agent with limits, and stop it. */
export function BoundAgents() {
  const { client } = useSwitch();
  const registry = useRegistry();
  const { data: agents = [] } = useLive<Agent[]>(registry?.enabled ? '/me/agents' : null);
  if (!registry?.enabled) return null;
  const mine = agents.filter(({ revoked }) => !revoked);
  return (
    <section aria-label="Registered agents">
      <h2>Registered agents</h2>
      {registry.bindings
        .filter(({ status }) => status === 'active')
        .map((binding) => (
          <article key={binding.id} className="card">
            <h3>{binding.agent_name}</h3>
            <p>
              Can pay anyone up to {rupees(binding.per_payment_limit_paise)} at a time, without
              asking you.
            </p>
            <Used binding={binding} />
            <div className="actions">
              <Action
                quiet
                label="Stop"
                title={`Stop ${binding.agent_name} paying from your account?`}
                run={() => client.post(`/experimental/registry/bindings/${binding.id}/revoke`)}
              >
                <p>This takes effect at once.</p>
              </Action>
            </div>
          </article>
        ))}
      <SetUpForm
        title="Let a registered agent pay"
        button="Allow"
        send={(form) =>
          client.post('/experimental/registry/bindings', {
            agent_id: form.get('agent'),
            per_payment_limit_paise: paise(form, 'each'),
            monthly_limit_paise: paise(form, 'month'),
            pin: form.get('pin'),
          })
        }
      >
        <Choice
          name="agent"
          label="Agent"
          options={mine.map(({ id, name }) => ({ value: id, name }))}
        />
        <Amount name="each" label="Most for one payment" />
        <Amount name="month" label="Most in a month" />
      </SetUpForm>
    </section>
  );
}
