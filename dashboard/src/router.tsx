import { useSyncExternalStore, type ComponentProps } from 'react';

function subscribe(onChange: () => void) {
  addEventListener('popstate', onChange);
  return () => removeEventListener('popstate', onChange);
}

export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname);
export const useQuery = (name: string) =>
  useSyncExternalStore(subscribe, () => new URLSearchParams(location.search).get(name));

export function go(to: string) {
  history.pushState(null, '', to);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function Link({ to, ...rest }: { to: string } & ComponentProps<'a'>) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        // Leave "open in a new tab" to the browser.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        go(to);
      }}
    />
  );
}
