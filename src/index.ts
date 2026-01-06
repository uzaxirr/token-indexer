/**
 * Main Entry Point
 * Orchestrates the backfill and streaming jobs
 *
 * Usage:
 *   npm start           - Run backfill (if needed) then start streaming
 *   npm run backfill    - Run only the backfill job
 *   npm run stream      - Run only the streaming worker
 */

import { DatabaseClient } from './db/client';
import { HeliusClient } from './services/helius';
import { BackfillJob } from './backfill';
import { LaserStreamWorker } from './stream-laserstream';
import { getConfig } from './utils/config';
import { createLogger } from './utils/logger';

const logger = createLogger('main');

async function main() {
  logger.info('Starting Solana Token Indexer');

  // Load configuration
  const config = getConfig();

  // Initialize database
  const db = new DatabaseClient(config.databaseUrl);
  await db.initialize();

  // Initialize Helius client
  const helius = new HeliusClient(config.heliusApiKey);

  // Check current stats
  const stats = await db.getStats();
  logger.info({
    totalTransfers: stats.totalTransfers,
    uniqueMints: stats.uniqueMints,
    dateRange: stats.dateRange,
  }, 'Current database state');

  // Check backfill status
  const backfillCheckpoint = await db.getBackfillCheckpoint();

  // Run backfill if not completed
  if (backfillCheckpoint.status !== 'completed') {
    logger.info({ status: backfillCheckpoint.status }, 'Backfill not complete, starting backfill job');

    const backfillJob = new BackfillJob(
      db,
      helius,
      config.tokenMints,
      config.backfillDays,
      config.backfillBatchSize
    );

    try {
      await backfillJob.run();
    } catch (error) {
      logger.error({ error }, 'Backfill failed, will retry on next startup');
    }
  } else {
    logger.info('Backfill already completed, skipping');
  }

  // Start LaserStream worker
  logger.info('Starting LaserStream worker');

  const streamWorker = new LaserStreamWorker(
    db,
    config.heliusApiKey,
    config.tokenMints,
    config.laserstreamEndpoint
  );

  // Handle graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down...');
    await db.updateStreamCheckpoint({ status: 'stopped' });
    await db.close();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // Start streaming
  await streamWorker.start();
}

// Run the application
main().catch((error) => {
  logger.error({ error }, 'Application failed');
  process.exit(1);
});
