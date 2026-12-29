import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: './worker/src/index.ts',
      miniflare: {
        // Keep runtime behavior aligned with the production Worker configuration.
        compatibilityDate: '2026-11-10',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB'],
        r2Buckets: ['BUCKET'],
        versionMetadata: 'VERSION_METADATA',
        bindings: {
          ADMIN_USERNAME: 'admin',
          ADMIN_PASSWORD: 'local-test-password',
          CODE_HASH_PEPPER: '1111111111111111111111111111111111111111111111111111111111111111',
          SESSION_SECRET: '2222222222222222222222222222222222222222222222222222222222222222',
          APP_VERSION: '2.10.0',
          R2_BUCKET_NAME: 'r2filebox-files',
          D1_DATABASE_NAME: 'r2filebox-db',
        },
      },
    }),
  ],
  test: {
    include: ['worker/test/**/*.test.ts'],
  },
})
