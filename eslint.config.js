import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const MODEL_SDKS = [
  'openai',
  '@anthropic-ai/sdk',
  '@google/genai',
  '@google/generative-ai',
  'ollama',
];

export default defineConfig(
  // .claude/worktrees holds the checkouts of other Claude Code sessions, such as a PR under review.
  // travel-eval/ holds the teacher's eval.mjs and published dev-set/data byte-for-byte.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'e2e/test-results/**',
      '.agents/**',
      '.claude/worktrees/**',
      'travel-eval/**',
      'runs/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // Express knows an error handler by its four parameters, so `_next` must stay.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // Configuration is read in one place, so .env.example can list every variable.
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/config.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: 'Read configuration only in apps/api/src/config.ts.',
        },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest'], reactRefresh.configs.vite],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: 'Browser code must not read process.env; only public VITE_* values are allowed.',
        },
        {
          object: 'window',
          property: 'fetch',
          message: 'Call the backend only through apps/web/src/api/client.ts.',
        },
        {
          object: 'globalThis',
          property: 'fetch',
          message: 'Call the backend only through apps/web/src/api/client.ts.',
        },
      ],
    },
  },
  {
    // Every browser API call goes through the single client module (except client.ts itself).
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/api/client.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: 'Call the backend only through apps/web/src/api/client.ts.',
        },
      ],
    },
  },
  {
    // Tests never reach a model or the network (CLAUDE.md, Never).
    files: ['**/test/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: MODEL_SDKS.map((name) => ({
            name,
            message: 'Tests must not call a real model. Inject a fake.',
          })),
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Tests must not reach the network. Use supertest on the app.' },
      ],
    },
  },
);
