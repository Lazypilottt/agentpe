import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = fileURLToPath(new URL('..', import.meta.url));

export default {
  // Only the Docker image needs the self-contained server.
  ...(process.env.STANDALONE && { output: 'standalone' as const }),
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
} satisfies NextConfig;
