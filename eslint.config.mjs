// SPDX-License-Identifier: Apache-2.0
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
    },
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: [
            'src/**/*.ts',
            'apps/hr-learning/src/**/*.ts',
            'apps/hr-learning/test/**/*.ts',
        ],
        rules: {
            '@typescript-eslint/no-unused-vars': [
                'warn',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
            ],
            '@typescript-eslint/no-explicit-any': 'warn',
        },
    },
    {
        files: [
            'src/**/*.test.ts',
            'apps/hr-learning/src/**/*.test.ts',
            'apps/hr-learning/test/**/*.test.ts',
        ],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
        },
    }
);
