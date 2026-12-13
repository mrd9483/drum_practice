import { defineConfig } from 'vite';

// GitHub Pages serves the app from /drum_practice/; local dev and preview use /.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
});
