import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const vendorSdks = ['@anthropic-ai/*', 'openai', 'openai/*', '@google/*', '@google-cloud/*'];

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'fixtures', 'playwright-report', 'test-results', 'agent-instructions'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      // Vendor SDKs may only be imported by provider adapters.
      'no-restricted-imports': ['error', { patterns: [{ group: vendorSdks, message: 'Vendor SDKs may only be imported inside src/providers/.' }] }],
    },
  },
  { files: ['src/providers/**'], rules: { 'no-restricted-imports': 'off' } },
  {
    files: ['src/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
);
