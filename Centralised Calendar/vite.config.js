import { textSizeCss, textSizeHtml } from '../Website/text-size-css.mjs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const sharedAppearance = existsSync(path.resolve(directory, '../shared/appearance.js'))
  ? path.resolve(directory, '../shared/appearance.js')
  : path.resolve(directory, '../Website/shared/appearance.js');

export default defineConfig({
  plugins: [react(), textSizeHtml()],
  css: { postcss: { plugins: [textSizeCss()] } },
  resolve: {
    alias: {
      '@mwa/appearance': sharedAppearance,
      '@mwa/access': path.resolve(directory, '../Website/shared/module-access.js'),
      '@mwa/calendar-entry': path.resolve(directory, '../Website/calendar-redirect/entry.js')
    },
    dedupe: ['react', 'react-dom', 'firebase']
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: 'hidden',
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('node_modules')) {
            if (
              normalized.includes('/react/') ||
              normalized.includes('/react-dom/') ||
              normalized.includes('/scheduler/')
            )
              return 'react-vendor';
            if (
              normalized.includes('@firebase/firestore') ||
              normalized.includes('firebase/firestore')
            )
              return 'firebase-firestore';
            if (normalized.includes('@firebase/auth') || normalized.includes('firebase/auth'))
              return 'firebase-auth';
            if (
              normalized.includes('@firebase/functions') ||
              normalized.includes('firebase/functions')
            )
              return 'firebase-functions';
            if (normalized.includes('@firebase/') || normalized.includes('/firebase/'))
              return 'firebase-app';
          }
        }
      }
    }
  }
});
