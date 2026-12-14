import websiteConfig from './vite.config.js';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const calendar = existsSync(path.join(directory, 'calendar-app/src'))
  ? path.join(directory, 'calendar-app')
  : path.resolve(directory, '../Centralised Calendar');
// Use this website's installed build tools for both bundles, including on Windows ARM.
export default {
  ...websiteConfig,
  root: calendar,
  // One canonical env folder for the integrated build (Website/.env*); setup-env still writes
  // Centralised Calendar/.env.local for the standalone Calendar dev server.
  envDir: directory,
  build: {
    emptyOutDir: true,
    sourcemap: 'hidden',
    chunkSizeWarningLimit: 1000,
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
};
