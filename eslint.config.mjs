import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import prettierConfig from 'eslint-config-prettier';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'coverage/**',
      '.vite/**',
      '.wrangler/**',
      'Website/cloudflare-preview/**',
      'Website/functions/generated/**',
      'Project Documentation/**'
    ]
  },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],
      'no-empty': ['error', { allowEmptyCatch: true }]
    }
  },
  {
    files: [
      'Website/website/**/*.{js,jsx,mjs}',
      'Website/shared/**/*.{js,mjs}',
      'Website/calendar-redirect/**/*.js',
      'Centralised Calendar/src/**/*.{js,jsx,mjs}'
    ],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true }
      },
      globals: {
        ...globals.browser,
        ...globals.es2024,
        __MWA_BUILD_ID__: 'readonly'
      }
    },
    plugins: {
      react,
      'react-hooks': reactHooks
    },
    settings: {
      react: { version: '18.3' }
    },
    rules: {
      'react/jsx-uses-react': 'error',
      'react/jsx-uses-vars': 'error',
      'react/jsx-no-undef': 'error',
      'react/jsx-no-duplicate-props': 'error',
      'react/jsx-key': 'warn',
      'react/prop-types': 'off',
      'react/react-in-jsx-scope': 'off',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn'
    }
  },
  {
    files: [
      'Website/**/*.test.{js,mjs}',
      'Website/**/*browser-fixture.mjs',
      'Centralised Calendar/**/*.test.{js,mjs}'
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2024
      }
    }
  },
  {
    files: ['Website/functions/**/*.js', 'Centralised Calendar/functions/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.es2024
      }
    }
  },
  {
    files: [
      'eslint.config.mjs',
      'scripts/**/*.mjs',
      'Website/*.{js,mjs}',
      'Website/functions/**/*.mjs',
      'Centralised Calendar/*.{js,mjs}',
      'Centralised Calendar/scripts/**/*.{js,mjs}'
    ],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.es2024
      }
    }
  },
  {
    files: ['Website/scripts/**/*.cjs', 'Centralised Calendar/scripts/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.es2024
      }
    }
  },
  prettierConfig
];
