import { createServer } from 'node:http';
import { config } from './config.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime.js';

const server = createServer(createApp());
await attachRealtime(server);
server.listen(config.port, () => console.log(`DeepakState API listening on :${config.port}`));

if (config.runWorkerInApi) {
  const { startWorker } = await import('./jobs.js');
  await startWorker();
  console.log('DeepakState worker started inside the API process');
}
