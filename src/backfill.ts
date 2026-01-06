/**
 * Backfill Job
 * Fetches historical token transfer data using Helius Enhanced Transactions API
 *
 * This job:
 * 1. Checks for existing checkpoint to resume from
 * 2. Fetches transactions in batches with pagination
 * 3. Parses token transfers and inserts into database
 * 4. Updates checkpoint after each batch for crash recovery
 */

import { DatabaseClient } from './db/client';
import { HeliusClient } from './services/helius';
import { TokenTransfer } from './types';
import { getConfig } from './utils/config';
import { createLogger } from './utils/logger';

const logger = createLogger('backfill');

export class BackfillJob {
  private db: DatabaseClient;
  private helius: HeliusClient;
  private tokenMints: string[];
  private backfillDays: number;
  private batchSize: number;

  constructor(
    db: DatabaseClient,
    helius: HeliusClient,
    tokenMints: string[],
    backfillDays: number,
    batchSize: number
  ) {
    this.db = db;
    this.helius = helius;
    this.tokenMints = tokenMints;
    this.backfillDays = backfillDays;
    this.batchSize = batchSize;
  }

  /**
   * Run the backfill job
   */
  async run(): Promise<void> {
    logger.info({
      tokenMints: this.tokenMints.length,
      backfillDays: this.backfillDays,
    }, 'Starting backfill job');

    // Check existing checkpoint
    const checkpoint = await this.db.getBackfillCheckpoint();

    if (checkpoint.status === 'completed') {
      logger.info('Backfill already completed. Skipping.');
      return;
    }

    // Mark as in progress
    await this.db.updateBackfillCheckpoint({
      status: 'in_progress',
      startedAt: new Date().toISOString(),
    });

    try {
      // Calculate time range
      const now = Math.floor(Date.now() / 1000);
      const startTime = now - (this.backfillDays * 24 * 60 * 60);

      logger.info({
        startTime: new Date(startTime * 1000).toISOString(),
        endTime: new Date(now * 1000).toISOString(),
      }, 'Backfill time range');

      // Process each token mint
      for (const mint of this.tokenMints) {
        await this.backfillMint(mint, startTime, now);
      }

      // Mark as completed
      await this.db.updateBackfillCheckpoint({
        status: 'completed',
        completedAt: new Date().toISOString(),
      });

      // Log final stats
      const stats = await this.db.getStats();
      logger.info({
        totalTransfers: stats.totalTransfers,
        uniqueMints: stats.uniqueMints,
        dateRange: stats.dateRange,
      }, 'Backfill completed successfully');

    } catch (error) {
      logger.error({ error }, 'Backfill failed');
      await this.db.updateBackfillCheckpoint({
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }

  /**
   * Backfill transfers for a specific mint
   */
  private async backfillMint(
    mint: string,
    startTime: number,
    endTime: number
  ): Promise<void> {
    logger.info({ mint }, 'Starting backfill for mint');

    let beforeSignature: string | undefined;
    let totalProcessed = 0;
    let batchCount = 0;
    let retryCount = 0;
    const maxRetries = 5;

    while (true) {
      try {
        batchCount++;

        // Fetch batch of transactions using Enhanced Transactions API
        const result = await this.helius.getTransactionsForAddress({
          address: mint,
          afterTime: startTime,
          beforeTime: endTime,
          limit: this.batchSize,
          beforeSignature,
        });

        const transactions = result.transactions;

        if (transactions.length === 0) {
          logger.info({ mint, totalProcessed }, 'No more transactions for mint');
          break;
        }

        // Parse and extract token transfers
        const transfers: TokenTransfer[] = [];
        for (const tx of transactions) {
          const txTransfers = this.helius.parseTokenTransfers(tx, [mint]);
          transfers.push(...txTransfers);
        }

        // Insert into database
        if (transfers.length > 0) {
          const inserted = await this.db.insertTransfersBatch(transfers);
          totalProcessed += inserted;

          logger.info({
            mint: mint.substring(0, 8) + '...',
            batch: batchCount,
            txCount: transactions.length,
            transfersFound: transfers.length,
            inserted,
            totalProcessed,
          }, 'Processed batch');
        } else {
          logger.info({
            mint: mint.substring(0, 8) + '...',
            batch: batchCount,
            txCount: transactions.length,
            transfersFound: 0,
          }, 'Batch had no transfers for target mint');
        }

        // Update checkpoint
        const lastTx = transactions[transactions.length - 1];
        await this.db.updateBackfillCheckpoint({
          lastPaginationToken: lastTx?.signature || null,
          lastSlot: lastTx?.slot || null,
          totalProcessed,
        });

        // Check if we have more pages
        if (!result.hasMore) {
          logger.info({ mint, totalProcessed }, 'Completed backfill for mint');
          break;
        }

        // Set pagination cursor for next batch
        beforeSignature = lastTx.signature;

        // Reset retry count on success
        retryCount = 0;

        // Small delay to avoid rate limiting
        await this.sleep(200);

      } catch (error) {
        retryCount++;
        logger.error({ error, mint, batchCount, retryCount }, 'Error processing batch');

        if (retryCount >= maxRetries) {
          logger.error({ mint, batchCount }, 'Max retries reached, stopping backfill for this mint');
          throw error;
        }

        // Exponential backoff on errors
        const backoffMs = Math.min(1000 * Math.pow(2, retryCount), 30000);
        logger.info({ backoffMs }, 'Backing off before retry');
        await this.sleep(backoffMs);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Run backfill if executed directly
async function main() {
  const config = getConfig();

  const db = new DatabaseClient(config.databaseUrl);
  await db.initialize();

  const helius = new HeliusClient(config.heliusApiKey);

  const backfill = new BackfillJob(
    db,
    helius,
    config.tokenMints,
    config.backfillDays,
    config.backfillBatchSize
  );

  try {
    await backfill.run();
  } finally {
    await db.close();
  }
}

// Only run if this file is executed directly
if (require.main === module) {
  main().catch((error) => {
    logger.error({ error }, 'Backfill failed');
    process.exit(1);
  });
}

export { BackfillJob as default };
