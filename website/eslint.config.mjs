import { defineConfig, globalIgnores } from 'eslint/config';
import coreWebVitals from 'eslint-config-next/core-web-vitals';
import typescript from 'eslint-config-next/typescript';

export default defineConfig([
  ...coreWebVitals,
  ...typescript,
  globalIgnores(['.next*/**', 'test-results/**', 'playwright-report/**', 'next-env.d.ts', 'data/planner.mjs']),
]);
