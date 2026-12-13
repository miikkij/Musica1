// Lint for the composer frontend (vanilla ES modules) and its tests.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    // __APP_VERSION__ / __APP_BUILD__: vite.config.js `define`
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.browser, __APP_VERSION__: 'readonly', __APP_BUILD__: 'readonly' } },
  },
  {
    files: ['test/**/*.js', 'e2e/**/*.js', '*.config.js', 'scripts/**/*.mjs'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node, ...globals.browser } },
  },
  {
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'smart'],
      'no-useless-assignment': 'error', // in ESLint 10's recommended set; on here already
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];
