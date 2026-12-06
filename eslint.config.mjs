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
            'apps/example/src/**/*.ts',
            'apps/example/test/**/*.ts',
            'packages/create-bridgekit-project/templates/example/src/**/*.ts',
            'packages/create-bridgekit-project/templates/example/vitest.config.ts',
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
            'apps/example/src/**/*.test.ts',
            'apps/example/test/**/*.test.ts',
            'packages/create-bridgekit-project/templates/example/src/**/*.test.ts',
        ],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
        },
    }
);
