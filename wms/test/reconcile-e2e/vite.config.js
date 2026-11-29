// Reconciliation browser test: builds only the transferred Pallets & Reconciliation screen, pointed at a stand-in on 127.0.0.1. Reads no .env.
import react from '@vitejs/plugin-react'; import tailwindcss from '@tailwindcss/vite'; import { defineConfig } from 'vite'; import path from 'node:path';
export default defineConfig(() => {
  if (process.env.VITE_NEXUS_BRIDGE !== 'on' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.VITE_SUPABASE_URL || '')) throw new Error('REFUSED: this harness only builds against a stand-in on 127.0.0.1');
  return { root: __dirname, envDir: path.resolve(__dirname, 'empty-env'), resolve: { dedupe: ['react', 'react-dom'], alias: { '@': path.resolve(__dirname, '../../src/receiving/app') } },
    plugins: [react(), tailwindcss()], build: { outDir: process.env.OUT, emptyOutDir: true, rollupOptions: { input: path.resolve(__dirname, 'reconcile.html') } } };
});
