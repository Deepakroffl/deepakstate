import { startWorker } from './jobs.js';

const worker = await startWorker();
console.log('DeepakState worker started');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await worker.stop();
    process.exit(0);
  });
}
