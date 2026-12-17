import { createApp } from './app.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { getPrimaryLanIp } from './lib/network.js';
import { waitForDatabase } from './lib/prisma.js';
import { reconcileOnStartup } from './services/jobQueue.js';
import { reconcileDocumentsOnStartup } from './services/documents.js';

const app = createApp();

try {
  await waitForDatabase();
  await reconcileOnStartup();
  await reconcileDocumentsOnStartup();
  const server = app.listen(config.port, () => {
    const lanIp = getPrimaryLanIp();
    logger.info(`studyflow-api listening`, {
      port: config.port,
      env: config.env,
      localUrl: `http://localhost:${config.port}`,
      ...(lanIp ? { networkUrl: `http://${lanIp}:${config.port}` } : {}),
    });
  });

  const shutdown = async (signal) => {
    logger.info(`${signal} received, shutting down…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
} catch (err) {
  logger.error('failed to start', { message: err.message });
  process.exit(1);
}

//
//
