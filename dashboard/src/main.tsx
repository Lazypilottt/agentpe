import { createRoot } from 'react-dom/client';

export const NOTICE = 'Independent simulator, not affiliated with NPCI or any bank.';

createRoot(document.getElementById('root')!).render(
  <main>
    <p>{NOTICE}</p>
    <h1>AgentPe sandbox</h1>
  </main>,
);
