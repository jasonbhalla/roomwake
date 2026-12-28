import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Extra host names the dev and preview servers answer to, comma-separated. Needed when the
// page is opened from another device by a host name rather than an IP address.
const allowedHosts = process.env.ROOMWAKE_ALLOWED_HOSTS?.split(',').filter(Boolean) ?? [];

export default defineConfig({
  root: fileURLToPath(new URL('./demo', import.meta.url)),
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 4100, strictPort: true, allowedHosts },
  preview: { port: 4100, strictPort: true, allowedHosts },
});
