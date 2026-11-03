import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit({ adapter: adapter({ out: 'build' }), alias: { '$lib': 'src/lib' } })],
  server: { host: '0.0.0.0', fs: { allow: ['.'] } },
  ssr: { external: ['better-sqlite3'] }
});
