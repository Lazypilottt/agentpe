import type { Failure, PaymentResult } from '@agentpe/client';
import { SwitchError } from '@agentpe/client';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { words } from './format.ts';
import { Link } from './router.tsx';

type Tone = 'good' | 'waiting' | 'back' | 'bad' | 'over';

const ICON: Record<Tone, string> = { good: '✓', waiting: '…', back: '↩', bad: '✕', over: '–' };
const TONES: Record<string, Tone> = {
  success: 'good',
  late_success: 'good',
  active: 'good',
  approved: 'good',
  allowed: 'good',
  executed: 'good',
  created: 'waiting',
  pending: 'waiting',
  requested: 'waiting',
  notified: 'waiting',
  awaiting_approval: 'waiting',
  paused: 'waiting',
  reversed: 'back',
  failed: 'bad',
  declined: 'bad',
  refused: 'bad',
};

/** A status always has an icon and a word, so colour is never the only signal. */
export function Status({ value }: { value: string }) {
  const tone = TONES[value] ?? 'over';
  return (
    <span className={`status ${tone}`}>
      <span aria-hidden="true" className="status-icon">
        {ICON[tone]}
      </span>
      {words(value)}
    </span>
  );
}

export function Meter({ used, of, label }: { used: number; of: number; label: string }) {
  const percent = of > 0 ? Math.min(100, (used / of) * 100) : 0;
  return (
    <div className="meter">
      <span>{label}</span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={of}
        aria-valuenow={used}
        className="track"
      >
        <div className="fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function RuleLink({ id }: { id: string }) {
  return (
    <Link to={`/rules#${id}`} className="rule">
      {id}
    </Link>
  );
}

export function Refusal({ failure }: { failure: Failure }) {
  return (
    <p role="alert" className="refusal">
      {failure.message}
      {failure.rule_violation && (
        <>
          {' '}
          Rule: <RuleLink id={failure.rule_violation} />
        </>
      )}
    </p>
  );
}

export function toFailure(error: unknown): Failure {
  if (error instanceof SwitchError) return error.failure;
  return { code: 'offline', message: 'The switch cannot be reached. Try again.' };
}

/** A button that asks before it acts, and asks for the test PIN when the switch needs one. */
export function Action(props: {
  label: string;
  title: string;
  children?: ReactNode;
  pin?: boolean;
  quiet?: boolean;
  run: (pin: string) => Promise<unknown>;
}) {
  const { label, title, children, pin = false, quiet = false, run } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const heading = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setFailure(undefined);
    try {
      const answer = (await run(String(new FormData(form).get('pin') ?? ''))) as
        PaymentResult | undefined;
      if (answer?.error) setFailure(answer.error);
      else dialog.current?.close();
    } catch (error) {
      setFailure(toFailure(error));
    } finally {
      form.reset();
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={quiet ? 'quiet' : ''}
        onClick={() => {
          setFailure(undefined);
          dialog.current?.showModal();
        }}
      >
        {label}
      </button>
      <dialog ref={dialog} aria-labelledby={heading}>
        <form onSubmit={submit}>
          <h2 id={heading}>{title}</h2>
          {children}
          {pin && <PinField />}
          {failure && <Refusal failure={failure} />}
          <div className="actions">
            <button type="button" className="quiet" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="submit" disabled={busy}>
              {label}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export function PinField() {
  return (
    <label>
      Test PIN
      <input name="pin" type="password" inputMode="numeric" autoComplete="off" required />
      <small>A made-up PIN for this simulator. Never type a real one.</small>
    </label>
  );
}
