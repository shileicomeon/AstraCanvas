import { defineConfig, type Connect, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { reviewMiddleware } from './server/reviews.mjs';
import { localEndpoints } from './src/ai/localEndpoints';

const guardLocalModel: Connect.NextHandleFunction = (req, res, next) => {
  if (!req.url?.startsWith('/__local-model/')) return next();
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
  const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '');
  const sameOrigin = (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host)
    && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');
  const status = req.method === 'GET' && req.url === '/__local-model/status';
  const route = localEndpoints.some(({ path }) =>
    (req.method === 'GET' && req.url === path + '/models') ||
    (req.method === 'POST' && req.url === path + '/chat/completions'));
  if (!loopback || !localHost || !sameOrigin || (!route && !status)) {
    res.statusCode = 403;
    res.end('Local model route unavailable');
    return;
  }
  if (status) {
    res.writeHead(204, { 'x-productspace-local-model': '1', 'cache-control': 'no-store' });
    res.end();
    return;
  }
  next();
};

const localModelPlugin: Plugin = {
  name: 'productspace-local-model',
  configureServer(server) {
    server.middlewares.use(guardLocalModel);
  },
  configurePreviewServer(server) {
    server.middlewares.use(guardLocalModel);
  }
};

export default defineConfig({
  plugins: [vue(), localModelPlugin, {
    name: 'productspace-review',
    configureServer(server) {
      server.middlewares.use(reviewMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(reviewMiddleware());
    }
  }],
  resolve: {
    alias: {
      '@': path.resolve(process.cwd(), 'src')
    }
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: Object.fromEntries(localEndpoints.map(({ origin, path }) => [path, {
      target: origin,
      changeOrigin: true,
      rewrite: (requestPath: string) => '/v1' + requestPath.slice(path.length)
    }]))
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500
  }
});
