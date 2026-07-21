import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-types/**',
      '**/node_modules/**',
      '**/*.d.ts',
      // Emitted next to sources by a stray tsc run — never source.
      'apps/*/vite.config.js',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.browser },
    },
    rules: {
      /**
       * ARCHITECTURE.md §25 T7.1 — stored XSS via item names and order notes
       * rendered on the KDS. Gate 5.1 greps for this too, but failing at lint
       * time is faster feedback.
       */
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]',
          message: 'dangerouslySetInnerHTML is banned — see ARCHITECTURE.md §25 T7.1.',
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      /**
       * Numbers in template literals are fine and pervasive here — money is
       * integer paise, so error messages interpolate numbers constantly.
       * Everything else the rule catches (objects, nullables) stays banned.
       */
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },

  {
    files: ['apps/**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },

  // Node-side tooling: no type-aware linting, Node globals.
  // The disableTypeChecked spread must come before languageOptions, or it
  // overwrites the globals we set here.
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js', '**/vite.config.ts', 'vitest.config.ts'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: { ...globals.node },
    },
  },
);
