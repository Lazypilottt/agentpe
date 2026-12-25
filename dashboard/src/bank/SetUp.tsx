import type { Agent, Failure, Merchant, User } from '@agentpe/client';
import { useState, type FormEvent, type ReactNode } from 'react';
import { PROFILE, toPaise } from '../format.ts';
import { useLive, useSwitch } from '../live.tsx';
import { PinField, Refusal, toFailure } from '../ui.tsx';

/** Forms for giving permission directly, without an agent asking first. */
export function SetUp() {
  const { client } = useSwitch();
  const { data: shops = [] } = useLive<Merchant[]>('/sim/merchants');
  const { data: people = [] } = useLive<User[]>('/sim/users');
  const { data: agents = [] } = useLive<Agent[]>('/me/agents');
  const { data: me } = useLive<User>('/me');
  const [type, setType] = useState('ai');

  const others = people
    .filter((person) => person.id !== me?.id)
    .map((person) => ({ value: person.vpa, name: person.name }));
  const mine = agents
    .filter((agent) => !agent.revoked)
    .map((agent) => ({ value: agent.id, name: agent.name }));
  const shopOptions = shops.map((shop) => ({ value: shop.vpa, name: shop.name }));

  return (
    <section aria-label="Set up">
      <h2>Set up</h2>
      <SetUpForm
        title="Set money aside for a shop"
        button="Set aside"
        send={(form) =>
          client.post('/reserve/blocks', {
            merchant_vpa: form.get('merchant'),
            amount_paise: paise(form, 'amount'),
            valid_days: Number(form.get('days')),
            pin: form.get('pin'),
          })
        }
      >
        <Choice name="merchant" label="Shop" options={shopOptions} />
        <Amount name="amount" label="Amount" />
        <label>
          Days
          <input name="days" type="number" min={1} defaultValue={30} required />
        </label>
      </SetUpForm>
      <SetUpForm
        title="Let someone pay from this account"
        button="Link"
        send={(form) =>
          client.post('/circle/delegations', {
            secondary_type: type,
            secondary: form.get('secondary'),
            // Only a person can be made to ask every time (circle.software.full_only).
            mode: form.get('mode') ?? 'full',
            pin: form.get('pin'),
          })
        }
      >
        <label>
          Kind
          <select value={type} onChange={(event) => setType(event.target.value)}>
            {Object.entries(PROFILE).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Choice name="secondary" label="Who" options={type === 'person' ? others : mine} />
        {type === 'person' && (
          <label>
            Permission
            <select name="mode">
              <option value="full">Can pay within limits (full delegation)</option>
              <option value="partial">Must ask every time (partial delegation)</option>
            </select>
          </label>
        )}
      </SetUpForm>
      <SetUpForm
        title="Set up AutoPay"
        button="Start AutoPay"
        send={(form) =>
          client.post('/autopay/mandates', {
            merchant_vpa: form.get('merchant'),
            max_amount_paise: paise(form, 'amount'),
            frequency: form.get('frequency'),
            start_date: form.get('start'),
            end_date: form.get('end'),
            pin: form.get('pin'),
          })
        }
      >
        <Choice name="merchant" label="Shop" options={shopOptions} />
        <Amount name="amount" label="Most it can take each time" />
        <label>
          How often
          <select name="frequency" defaultValue="monthly">
            {['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label>
          First debit
          <input name="start" type="date" required />
        </label>
        <label>
          Last day
          <input name="end" type="date" required />
        </label>
      </SetUpForm>
    </section>
  );
}

export function paise(form: FormData, name: string): number {
  const amount = toPaise(String(form.get(name)));
  if (amount === null) throw new BadAmount();
  return amount;
}

class BadAmount extends Error {}

export function SetUpForm(props: {
  title: string;
  button: string;
  children: ReactNode;
  send: (form: FormData) => Promise<unknown>;
}) {
  const { title, button, children, send } = props;
  const [failure, setFailure] = useState<Failure>();
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setFailure(undefined);
    setDone(false);
    try {
      await send(new FormData(form));
      setDone(true);
      form.reset();
    } catch (error) {
      setFailure(
        error instanceof BadAmount
          ? { code: 'amount', message: 'Type an amount in rupees, such as 250 or 99.50.' }
          : toFailure(error),
      );
    }
  }

  return (
    <details className="card">
      <summary>{title}</summary>
      <form onSubmit={submit}>
        {children}
        <PinField />
        {failure && <Refusal failure={failure} />}
        {done && <p role="status">✓ Done. It is listed under what you have allowed.</p>}
        <button type="submit">{button}</button>
      </form>
    </details>
  );
}

export function Amount({ name, label }: { name: string; label: string }) {
  return (
    <label>
      {label} (₹)
      <input name={name} inputMode="decimal" autoComplete="off" required />
    </label>
  );
}

export function Choice(props: {
  name: string;
  label: string;
  options: { value: string; name: string }[];
}) {
  return (
    <label>
      {props.label}
      <select name={props.name} required>
        {props.options.map(({ value, name }) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
