import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// The commit is baked in and written to /version.json, so an open tab can tell that a newer build is live (src/VersionWatch.jsx).
const build = process.env.COMMIT_REF || `local-${Date.now()}`;
export default defineConfig({
  plugins: [react(), { name: 'shipbay-version', generateBundle() { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build }) }); } }],
  define: { __SHIPBAY_BUILD__: JSON.stringify(build) },
});
