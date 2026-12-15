import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('migrations');
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            BASE_URL: 'http://localhost',
            CONTENT_URL: 'http://127.0.0.1',
            AUTH_MODE: 'mock',
            ALLOWED_EMAILS: 'a@x.com',
            ALLOWED_ACCOUNTS: 'a@x.com',
            SESSION_SECRET: 's'.repeat(32),
            MACHINE_SECRETS: `laptop:${'l'.repeat(32)}`,
          },
        },
      }),
    ],
    test: {
      include: ['test/cloudflare/**/*.test.ts'],
      setupFiles: ['test/cloudflare/apply-migrations.ts'],
    },
  };
});
