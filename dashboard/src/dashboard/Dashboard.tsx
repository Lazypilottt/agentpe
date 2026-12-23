import { ExperimentalNotice, Registry } from '../experimental/Registry.tsx';
import { LiveProvider, useSwitch } from '../live.tsx';
import { Link } from '../router.tsx';
import { ClockControls } from './ClockControls.tsx';
import { Ledger } from './Ledger.tsx';
import { Payments } from './Payments.tsx';
import { Permissions } from './Permissions.tsx';
import { Rules } from './Rules.tsx';

const PAGES = [
  { path: '/', name: 'Payments', page: Payments },
  { path: '/permissions', name: 'Permissions', page: Permissions },
  { path: '/ledger', name: 'Ledger', page: Ledger },
  { path: '/rules', name: 'Rulebook', page: Rules },
  { path: '/registry', name: 'Agent registry', page: Registry },
];

export function Dashboard({ path }: { path: string }) {
  const current = PAGES.find((page) => page.path === path) ?? PAGES[0]!;
  return (
    <LiveProvider>
      <ExperimentalNotice />
      <header className="top">
        <strong className="brand">AgentPe sandbox</strong>
        <nav aria-label="Dashboard">
          {PAGES.map(({ path, name }) => (
            <Link key={path} to={path} aria-current={path === current.path ? 'page' : undefined}>
              {name}
            </Link>
          ))}
          <Link to="/bank">Bank app</Link>
        </nav>
        <Connection />
      </header>
      <ClockControls />
      <main>
        <current.page />
      </main>
    </LiveProvider>
  );
}

export function Connection() {
  const { connected } = useSwitch();
  return (
    <span className="connection" role="status">
      {connected ? 'Live' : 'Connecting…'}
    </span>
  );
}
