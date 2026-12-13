import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  auth: true,
  functions: {
    api: {
      name: 'drum practice api',
      source: 'api/index.ts',
      env: {
        // Browser origins allowed to call the API (CORS); comma-separated.
        ALLOWED_ORIGINS: 'http://localhost:5173,https://mrd9483.github.io',
        // Neon Auth user ids that may use the API (comma-separated); set in .env.local.
        ALLOWED_USER_IDS: { value: process.env.ALLOWED_USER_IDS, required: true },
      },
    },
  },
});
