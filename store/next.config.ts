import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = fileURLToPath(new URL('..', import.meta.url));

export default {
  // Only the Docker image needs the self-contained server.
  ...(process.env.STANDALONE && { output: 'standalone' as const }),
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
  // proxy.ts refuses larger bodies when they say their size. This covers those that do not.
  experimental: { proxyClientMaxBodySize: '64kb' },
} satisfies NextConfig;
