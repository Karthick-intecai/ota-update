import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', 'examples/**', 'poc/**', 'sdk/android/**', 'sdk/ios/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
);
