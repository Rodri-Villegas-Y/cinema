import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The reference TV (Tizen 9.0 / SamsungBrowser 8.0 = Chrome 120) runs modern
 * JS. Older TVs can be supported by lowering the target, e.g.
 * `VITE_BUILD_TARGET=chrome87 npm run build` — no app code changes needed.
 */
const DEFAULT_BUILD_TARGET = 'chrome120';

/** Dev server: everything the app calls is same-origin and proxied. */
const BACKEND_ORIGIN = 'http://localhost:8080';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react()],
    build: {
      target: env.VITE_BUILD_TARGET || DEFAULT_BUILD_TARGET,
      outDir: 'dist',
      emptyOutDir: true,
    },
    server: {
      // The TV and other LAN devices reach the dev server through the host.
      host: true,
      proxy: {
        '/api': { target: BACKEND_ORIGIN, changeOrigin: true },
        '/ws': {
          target: BACKEND_ORIGIN,
          changeOrigin: true,
          ws: true,
        },
      },
    },
  };
});
