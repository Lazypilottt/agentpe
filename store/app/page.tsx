import { connection } from 'next/server';
import { NOTICE, shop } from '../src/server.ts';
import { TOOL_INFO } from '../src/tools.ts';
import { Store } from './Store.tsx';

export default async function Page() {
  await connection();
  return (
    <Store
      products={shop().products()}
      tools={TOOL_INFO}
      notice={NOTICE}
      bankApp={process.env.BANK_APP_URL ?? 'http://localhost:5173/bank'}
    />
  );
}
