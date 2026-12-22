import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC emits the decorator metadata NestJS dependency injection needs (esbuild does not).
export default defineConfig({ plugins: [swc.vite({ module: { type: 'es6' } })] });
