import { createRequire } from 'node:module';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// eslint-config-next@15 ships eslintrc presets; its plugin carries the flat equivalents.
const nextRequire = createRequire(createRequire(import.meta.url).resolve('eslint-config-next'));
const nextPlugin = nextRequire('@next/eslint-plugin-next');

const NODE_ONLY = [
  { group: ['node:*'], message: 'Edge-safe code: use Web Crypto / @noble only (V3 §3.1, §3.2).' },
  {
    group: [
      'crypto', 'fs', 'path', 'pg', '@waggle/db', '@waggle/db/*', '@waggle/auth', '@waggle/auth/*', '@waggle/vault', '@waggle/vault/*',
      '@waggle/edge-client', '@waggle/edge-client/*', '@waggle/governance', '@waggle/governance/*',
    ],
    message: 'Edge-safe code: Node and database modules are forbidden.',
  },
];

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/.next/**', '**/.next-*/**', '**/dist/**', '**/coverage/**', '**/next-env.d.ts', '.claude/**', 'docs/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      'no-undef': 'off', // TypeScript resolves identifiers
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { '@next/next': nextPlugin },
    rules: { ...nextPlugin.configs.recommended.rules, ...nextPlugin.configs['core-web-vitals'].rules },
    settings: { next: { rootDir: 'apps/web' } },
  },
  {
    files: ['packages/contracts/src/**/*.ts', 'packages/traffic/src/**/*.ts', 'packages/attribution/src/**/*.ts', 'apps/edge/src/**/*.ts', 'apps/web/src/middleware.ts'],
    ignores: ['**/*.test.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: NODE_ONLY }] },
  },
  { files: ['**/src/cli/**/*.ts', 'scripts/**/*.ts'], rules: { 'no-console': 'off' } },
);
