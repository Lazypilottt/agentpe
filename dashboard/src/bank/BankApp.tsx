import type { Failure, User } from '@agentpe/client';
import { useCallback, useState, type FormEvent } from 'react';
import { Connection } from '../dashboard/Dashboard.tsx';
import { BoundAgents, ExperimentalNotice } from '../experimental/Registry.tsx';
import { rupees } from '../format.ts';
import { LiveProvider, switchClient, useLive } from '../live.tsx';
import { Link } from '../router.tsx';
import { PinField, Refusal, toFailure } from '../ui.tsx';
import { Activity } from './Activity.tsx';
import { Granted } from './Granted.tsx';
import { SetUp } from './SetUp.tsx';
import { Waiting } from './Waiting.tsx';

export interface Session {
  token: string;
  userId: string;
}

const STORED = 'bank-session';

function stored(): Session | null {
  try {
    return JSON.parse(sessionStorage.getItem(STORED) ?? 'null') as Session | null;
  } catch {
    return null;
  }
}

export function BankApp() {
  const [session, setSession] = useState(stored);
  const change = useCallback((next: Session | null) => {
    if (next) sessionStorage.setItem(STORED, JSON.stringify(next));
    else sessionStorage.removeItem(STORED);
    setSession(next);
  }, []);
  const signOut = useCallback(() => change(null), [change]);

  if (!session) {
    return (
      <LiveProvider>
        <ExperimentalNotice />
        <SignIn onSignedIn={change} />
      </LiveProvider>
    );
  }
  return (
    <LiveProvider token={session.token} onSignedOut={signOut}>
      <ExperimentalNotice />
      <header className="top">
        <strong className="brand">Test bank app</strong>
        <nav aria-label="Bank app">
          <Link to="/">Dashboard</Link>
          <button type="button" className="quiet" onClick={signOut}>
            Sign out
          </button>
        </nav>
        <Connection />
      </header>
      <main className="bank">
        <Account />
        <Waiting session={session} />
        <Granted />
        <BoundAgents />
        <SetUp />
        <Activity />
      </main>
    </LiveProvider>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: (session: Session) => void }) {
  const [failure, setFailure] = useState<Failure>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const { token, user } = await switchClient.post<{ token: string; user: User }>(
        '/auth/sign-in',
        { vpa: form.get('vpa'), pin: form.get('pin') },
      );
      onSignedIn({ token, userId: user.id });
    } catch (error) {
      setFailure(toFailure(error));
    }
  }

  return (
    <main className="sign-in">
      <h1>Test bank app</h1>
      <p>Sign in as one of the made-up people to see and control what agents can spend.</p>
      <form onSubmit={submit}>
        <label>
          Test user
          <select name="vpa" defaultValue="aditya@agentpe">
            <option value="aditya@agentpe">Aditya (PIN 1111)</option>
            <option value="aditya2@agentpe">Aditya 2 (PIN 2222)</option>
            <option value="aditya3@agentpe">Aditya 3 (PIN 3333)</option>
          </select>
        </label>
        <PinField />
        {failure && <Refusal failure={failure} />}
        <button type="submit">Sign in</button>
      </form>
      <p>
        <Link to="/">Go to the dashboard</Link>
      </p>
    </main>
  );
}

function Account() {
  const { data: user, error } = useLive<User>('/me');
  if (error) return <p role="alert">{error}</p>;
  if (!user) return null;
  return (
    <section className="account" aria-label="Account">
      <h1>{user.name}</h1>
      <p className="muted">
        {user.vpa} · {user.bank}
      </p>
      <p>
        <span className="figure hero">{rupees(user.available_paise)}</span> test money available
      </p>
      <p>
        <span className="figure">{rupees(user.blocked_paise)}</span> set aside in blocks
      </p>
    </section>
  );
}
