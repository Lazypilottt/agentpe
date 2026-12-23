import { createRoot } from 'react-dom/client';
import { BankApp } from './bank/BankApp.tsx';
import { Dashboard } from './dashboard/Dashboard.tsx';
import { usePath } from './router.tsx';
import './styles.css';

export const NOTICE = 'Independent simulator, not affiliated with NPCI or any bank.';

function App() {
  const path = usePath();
  return (
    <>
      <p className="notice">
        <strong>Test money only.</strong> {NOTICE}
      </p>
      {path.startsWith('/bank') ? <BankApp /> : <Dashboard path={path} />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
