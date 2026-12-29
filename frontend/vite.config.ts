import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

const WORKER_ORIGIN = 'http://localhost:8787'

/*
 * Keep `changeOrigin: false` and preserve the browser's `Host` and `Origin`
 * headers (`http://localhost:3000`). `wrangler dev` constructs `c.req.url` from
 * `Host`, so both the Worker's same-origin CSRF check and WebAuthn's signed
 * `clientDataJSON.origin` see `http://localhost:3000` without discrepancy.
 */
const proxyToWorker = {
  target: WORKER_ORIGIN,
  changeOrigin: false,
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    Components({
      resolvers: [ElementPlusResolver()],
      dts: false,
    }),
  ],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/admin': proxyToWorker,
      '/api': proxyToWorker,
      '/health': proxyToWorker,
    },
  },
})
