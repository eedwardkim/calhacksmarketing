import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  // Workspace packages ship TypeScript source.
  transpilePackages: [
    '@waggle/attribution', '@waggle/auth', '@waggle/connector-sdk', '@waggle/connectors-hive', '@waggle/connectors-sendgrid',
    '@waggle/contracts', '@waggle/conversion-sdk', '@waggle/db', '@waggle/edge-client', '@waggle/governance', '@waggle/ingest',
    '@waggle/metrics', '@waggle/qr', '@waggle/traffic', '@waggle/ui', '@waggle/vault',
  ],
  serverExternalPackages: ['pg'],
  // The image optimizer needs sharp, a native dependency V3 §1 rejects.
  images: { unoptimized: true },
  // `pnpm lint` covers the whole workspace with one configuration.
  eslint: { ignoreDuringBuilds: true },
  // Public wire paths (V3 §9.1). middleware.ts runs before rewrites, so its matcher excludes /v1 too.
  async rewrites() {
    return [
      { source: '/v1/ingest/events', destination: '/api/v1/ingest/events' },
      { source: '/v1/registry/:programKey', destination: '/api/v1/registry/:programKey' },
    ];
  },
};

export default config;
