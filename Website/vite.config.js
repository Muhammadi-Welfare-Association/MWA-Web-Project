import { textSizeCss, textSizeHtml } from './text-size-css.mjs';
import { embeddedImages } from './embedded-images.mjs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const calendar = existsSync(path.join(root, 'calendar-app/src'))
  ? path.join(root, 'calendar-app/src')
  : path.resolve(root, '../Centralised Calendar/src');

// In `vite dev`, swap inline 180KB base64 logo tags & CMS_MODEL logo defaults to static /images/mwa-logo.png.
function devFastEmbeddedLogo() {
  return {
    name: 'mwa-dev-fast-logo',
    apply: 'serve',
    enforce: 'pre',
    transformIndexHtml(html) {
      return html
        .replace(
          /(<img\b[^>]*\bclass="official-logo"[^>]*\bsrc=")data:image\/[^"]+(")/g,
          '$1/images/mwa-logo.png$2'
        )
        .replace(/"logo":"data:image\/[^"]+"/g, '"logo":"/images/mwa-logo.png"');
    }
  };
}

// In `vite dev`, serve `Website/dist/calendar-app` at `/calendar-app/*` so `/calendar/` works with a single `npm run dev`.
const DEV_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function devServeBuiltCalendarApp() {
  const calendarDist = path.resolve(root, 'dist/calendar-app');
  return {
    name: 'mwa-dev-calendar-app',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url || '').split('?')[0];
        if (rawUrl !== '/calendar-app' && !rawUrl.startsWith('/calendar-app/')) return next();
        if (!existsSync(calendarDist)) return next();
        const rel = rawUrl.slice('/calendar-app'.length).replace(/^\/+/, '') || 'index.html';
        const candidate = path.resolve(calendarDist, rel);
        if (candidate !== calendarDist && !candidate.startsWith(calendarDist + path.sep))
          return next();
        const targetFile =
          existsSync(candidate) && statSync(candidate).isFile()
            ? candidate
            : path.join(calendarDist, 'index.html');
        if (!existsSync(targetFile)) return next();
        const ext = path.extname(targetFile).toLowerCase();
        res.setHeader('Content-Type', DEV_MIME_TYPES[ext] || 'application/octet-stream');
        res.end(readFileSync(targetFile));
      });
    }
  };
}

export default defineConfig({
  define: { __MWA_BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  root: path.join(root, 'website'),
  envDir: root,
  plugins: [
    devFastEmbeddedLogo(),
    devServeBuiltCalendarApp(),
    react(),
    textSizeHtml(),
    embeddedImages()
  ],
  css: { postcss: { plugins: [textSizeCss()] } },
  resolve: {
    alias: {
      '@calendar': calendar,
      '@mwa/appearance': path.join(root, 'shared/appearance.js'),
      '@mwa/access': path.join(root, 'shared/module-access.js'),
      '@mwa/calendar-entry': path.join(root, 'calendar-redirect/entry.js')
    },
    dedupe: ['react', 'react-dom', 'firebase', 'exceljs']
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'firebase/app',
      'firebase/auth',
      'firebase/firestore',
      'firebase/functions'
    ]
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    proxy: {
      '/api/expenses/documents':
        process.env.VITE_USE_FIREBASE_EMULATORS === 'true'
          ? {
              target: 'http://127.0.0.1:5002',
              changeOrigin: true,
              rewrite: (p) =>
                '/project-7a4fb531-414f-4ade-88e/australia-southeast1/expensesDocumentsApi' +
                (p.replace(/^\/api\/expenses\/documents/, '') || '/')
            }
          : { target: 'https://refreshed.muhammadiwelfare.org.au', changeOrigin: true },
      '/api/expenses':
        process.env.VITE_USE_FIREBASE_EMULATORS === 'true'
          ? {
              target: 'http://127.0.0.1:5002',
              changeOrigin: true,
              rewrite: (p) =>
                '/project-7a4fb531-414f-4ade-88e/australia-southeast1/expensesApi' +
                (p.replace(/^\/api\/expenses/, '') || '/')
            }
          : { target: 'https://refreshed.muhammadiwelfare.org.au', changeOrigin: true },
      '/api/donations': { target: 'https://refreshed.muhammadiwelfare.org.au', changeOrigin: true },
      '/api': { target: 'https://websitecmsapi-5s3kgiefba-ts.a.run.app', changeOrigin: true }
    },
    fs: { allow: [root, path.dirname(calendar)] }
  },
  preview: {
    host: '127.0.0.1',
    port: 5000,
    strictPort: true,
    proxy: {
      '/api/donations': { target: 'https://refreshed.muhammadiwelfare.org.au', changeOrigin: true },
      '/api': { target: 'https://websitecmsapi-5s3kgiefba-ts.a.run.app', changeOrigin: true }
    }
  },
  build: {
    outDir: path.join(root, 'dist'),
    emptyOutDir: true,
    sourcemap: 'hidden',
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/'))
              return 'react-vendor';
            if (id.includes('@firebase/firestore') || id.includes('firebase/firestore'))
              return 'firebase-firestore';
            if (id.includes('@firebase/auth') || id.includes('firebase/auth'))
              return 'firebase-auth';
            if (id.includes('@firebase/functions') || id.includes('firebase/functions'))
              return 'firebase-functions';
            if (id.includes('@firebase/') || id.includes('/firebase/')) return 'firebase-app';
          }
        }
      }
    }
  }
});
