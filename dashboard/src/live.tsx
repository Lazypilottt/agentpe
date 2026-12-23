import { SwitchClient, SwitchError } from '@agentpe/client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

interface Live {
  client: SwitchClient;
  connected: boolean;
  /** Goes up whenever something changed in the switch. */
  version: number;
  /** Reads everything again, for changes that make no event, such as moving the clock. */
  refresh: () => void;
  onSignedOut: (() => void) | undefined;
}

const LiveContext = createContext<Live | null>(null);

export const switchClient = new SwitchClient({ baseUrl: '/api' });

/** Keeps one event stream open and tells every `useLive` below it when to read again. */
export function LiveProvider(props: {
  token?: string;
  onSignedOut?: () => void;
  children: ReactNode;
}) {
  const { token, onSignedOut, children } = props;
  const client = useMemo(() => switchClient.as(token), [token]);
  const [version, setVersion] = useState(0);
  const [connected, setConnected] = useState(false);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const stop = new AbortController();
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      // One payment makes several events, so wait a moment and read once.
      waiting ??= setTimeout(() => {
        waiting = undefined;
        refresh();
      }, 60);
    };
    const onOpen = () => {
      setConnected(true);
      changed();
    };
    void (async () => {
      for await (const _ of client.events({ signal: stop.signal, onOpen })) changed();
    })();
    return () => {
      stop.abort();
      clearTimeout(waiting);
      setConnected(false);
    };
  }, [client, refresh]);

  const live = useMemo(
    () => ({ client, connected, version, refresh, onSignedOut }),
    [client, connected, version, refresh, onSignedOut],
  );
  return <LiveContext value={live}>{children}</LiveContext>;
}

export function useSwitch(): Live {
  const live = useContext(LiveContext);
  if (!live) throw new Error('useSwitch needs a LiveProvider');
  return live;
}

/** Reads [path] and reads it again whenever the switch reports a change. */
export function useLive<T>(path: string | null): { data?: T; error?: string } {
  const { client, version, onSignedOut } = useSwitch();
  const [state, setState] = useState<{ path?: string | null; data?: T; error?: string }>({});

  useEffect(() => {
    if (path === null) return;
    const stop = new AbortController();
    client.get<T>(path, stop.signal).then(
      (data) => setState({ path, data }),
      (error: unknown) => {
        if (stop.signal.aborted) return;
        if (error instanceof SwitchError && error.status === 401) onSignedOut?.();
        const message =
          error instanceof SwitchError ? error.message : 'The switch cannot be reached.';
        setState((old) => ({ ...(old.path === path ? old : { path }), error: message }));
      },
    );
    return () => stop.abort();
  }, [client, path, version, onSignedOut]);

  // Never show one item's data under another's heading while the new one loads.
  if (state.path !== path) return {};
  return {
    ...(state.data !== undefined && { data: state.data }),
    ...(state.error !== undefined && { error: state.error }),
  };
}
