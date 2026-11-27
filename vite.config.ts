import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const require = createRequire(import.meta.url);
let alias = {};
try {
  require.resolve('react-is');
} catch {
  // Recharts uses only isFragment. Support offline builds with cached packages.
  alias = { 'react-is': fileURLToPath(new URL('./src/fragment.ts', import.meta.url)) };
}

let port = 8080;
try {
  const active = Number(readFileSync(new URL('./build/active-port.txt', import.meta.url), 'utf8'));
  if (active >= 8080 && active <= 8089) port = active;
} catch { /* Use the default for a directly launched engine. */ }
const target = 'http://127.0.0.1:' + port;

export default defineConfig({
  resolve: { alias },
  server: { proxy: { '/api': target, '/proxy': target } }
});

