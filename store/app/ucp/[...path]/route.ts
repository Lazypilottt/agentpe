import { ucp } from '../../../src/server.ts';

const handle = async (request: Request) => (await ucp()).handle(request);

/** The UCP checkout. */
export { handle as GET, handle as POST, handle as PUT };
