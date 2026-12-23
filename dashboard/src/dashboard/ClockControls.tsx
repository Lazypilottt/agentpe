import type { Clock, Failure } from '@agentpe/client';
import { useEffect, useState } from 'react';
import { formatTime } from '../format.ts';
import { useLive, useSwitch } from '../live.tsx';
import { Refusal, toFailure } from '../ui.tsx';

const STEPS = [
  { name: '+1 hour', seconds: 3600 },
  { name: '+1 day', seconds: 86_400 },
  { name: '+30 days', seconds: 30 * 86_400 },
];

export function ClockControls() {
  const { client, refresh } = useSwitch();
  const { data: clock } = useLive<Clock>('/sim/clock');
  const [token, setToken] = useState(() => sessionStorage.getItem('admin') ?? 'sandbox-admin');
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const now = useRunning(clock);

  async function run(path: string, body: object) {
    setBusy(true);
    setFailure(undefined);
    try {
      await client.as(token).post(path, body);
      refresh();
    } catch (error) {
      setFailure(toFailure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="clock" aria-label="Simulated clock">
      <time className="figure">{now === null ? '–' : `${formatTime(now)} IST`}</time>
      <span className="muted">{clock?.frozen ? 'Stopped' : 'Running'}</span>
      {STEPS.map(({ name, seconds }) => (
        <button
          key={name}
          type="button"
          className="quiet"
          disabled={busy}
          onClick={() => run('/sim/clock/advance', { seconds })}
        >
          {name}
        </button>
      ))}
      <button
        type="button"
        className="quiet"
        disabled={busy || !clock}
        onClick={() => run('/sim/clock/freeze', { frozen: !clock?.frozen })}
      >
        {clock?.frozen ? 'Run' : 'Stop'}
      </button>
      <details>
        <summary>Admin token</summary>
        <input
          type="password"
          aria-label="Admin token"
          autoComplete="off"
          value={token}
          onChange={(event) => {
            setToken(event.target.value);
            sessionStorage.setItem('admin', event.target.value);
          }}
        />
      </details>
      {failure && <Refusal failure={failure} />}
    </section>
  );
}

/** The simulated time now, counting on from the last answer unless the clock is stopped. */
function useRunning(clock: Clock | undefined): number | null {
  const [read, setRead] = useState<{ clock: Clock; at: number }>();
  const [tick, setTick] = useState(0);
  if (clock && read?.clock !== clock) setRead({ clock, at: performance.now() });
  useEffect(() => {
    const timer = setInterval(() => setTick(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!read) return null;
  const passed = read.clock.frozen ? 0 : Math.max(0, tick - read.at);
  return Date.parse(read.clock.now) + passed;
}
