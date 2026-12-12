import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import wails from '@wailsio/runtime/plugins/vite';

export default defineConfig({
  plugins: [react(), wails('./bindings')],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  build: {
    // WebKitGTK 2.40+ and WebView2 both support ES2022.
    target: 'es2022',
    cssTarget: 'safari16',
    reportCompressedSize: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    restoreMocks: true,
  },
});
