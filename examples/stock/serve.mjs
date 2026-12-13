import { createServer } from 'vite';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2]) throw new Error('Pass the completed Stock Observation integration workspace.');
const root = await realpath(process.argv[2]);
const { stocks } = await import(pathToFileURL(path.join(root, 'src/backend.ts')).href);
const server = await createServer({
  root,
  configFile: false,
  envDir: false,
  server: { host: '127.0.0.1', fs: { allow: [root, await realpath('node_modules')] } },
  plugins: [{ name: 'stock-observation-api', configureServer(dev) {
    dev.middlewares.use(async (request, response, next) => {
      if (!request.url?.startsWith('/api/')) return next();
      const result = stocks(new Request('http://localhost' + request.url, { method: request.method ?? 'GET' }));
      response.writeHead(result.status, { 'content-type': 'application/json' });
      response.end(await result.text());
    });
  } }],
});
await server.listen();
server.printUrls();
