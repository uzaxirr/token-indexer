/**
 * Streaming Worker
 * Receives real-time token transfers via Helius Webhooks
 *
 * This worker:
 * 1. Runs an HTTP server to receive webhook payloads
 * 2. Parses enhanced transaction data from Helius
 * 3. Inserts token transfers into the database
 * 4. Updates checkpoint for recovery
 *
 * To use this, you need to:
 * 1. Deploy this server with a public URL
 * 2. Register a webhook at https://dev.helius.xyz/webhooks
 * 3. Configure the webhook to send TRANSFER events to your URL
 */

import express, { Request, Response } from 'express';
import { DatabaseClient } from './db/client';
import { TokenTransfer, WebhookPayload } from './types';
import { getConfig } from './utils/config';
import { createLogger } from './utils/logger';

const logger = createLogger('stream');

export class StreamWorker {
  private db: DatabaseClient;
  private app: express.Application;
  private port: number;
  private tokenMints: Set<string>;
  private processedCount: number = 0;

  constructor(
    db: DatabaseClient,
    port: number,
    tokenMints: string[]
  ) {
    this.db = db;
    this.port = port;
    this.tokenMints = new Set(tokenMints);
    this.app = express();
    this.setupRoutes();
  }

  /**
   * Set up Express routes
   */
  private setupRoutes(): void {
    // Parse JSON bodies
    this.app.use(express.json({ limit: '10mb' }));

    // Health check endpoint
    this.app.get('/health', (_req: Request, res: Response) => {
      res.json({
        status: 'healthy',
        processedCount: this.processedCount,
        uptime: process.uptime(),
      });
    });

    // Webhook endpoint for Helius
    this.app.post('/webhook', async (req: Request, res: Response) => {
      try {
        await this.handleWebhook(req.body);
        res.status(200).send('OK');
      } catch (error) {
        logger.error({ error }, 'Error processing webhook');
        // Still return 200 to prevent Helius from retrying
        // (we'll handle retries ourselves via checkpoints)
        res.status(200).send('OK');
      }
    });

    // Stats endpoint
    this.app.get('/stats', async (_req: Request, res: Response) => {
      try {
        const stats = await this.db.getStats();
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: 'Failed to get stats' });
      }
    });
  }

  /**
   * Handle incoming webhook payload
   */
  private async handleWebhook(payload: WebhookPayload | WebhookPayload[]): Promise<void> {
    // Helius can send single events or arrays
    const events = Array.isArray(payload) ? payload : [payload];

    const transfers: TokenTransfer[] = [];

    for (const event of events) {
      // Process token transfers from enhanced webhook data
      if (event.tokenTransfers && event.tokenTransfers.length > 0) {
        for (const transfer of event.tokenTransfers) {
          // Filter by token mints if configured
          if (this.tokenMints.size > 0 && !this.tokenMints.has(transfer.mint)) {
            continue;
          }

          transfers.push({
            signature: event.signature,
            slot: event.slot,
            blockTime: event.timestamp ? new Date(event.timestamp * 1000) : null,
            sourceAddress: transfer.fromUserAccount,
            destinationAddress: transfer.toUserAccount,
            mint: transfer.mint,
            amount: transfer.tokenAmount.toString(),
            decimals: 0, // Enhanced webhooks don't always provide decimals
            fee: event.fee,
            success: true, // Enhanced webhooks only send successful transactions
            source: 'stream',
          });
        }
      }
    }

    // Insert transfers
    if (transfers.length > 0) {
      const inserted = await this.db.insertTransfersBatch(transfers);
      this.processedCount += inserted;

      // Update checkpoint with latest slot
      const latestSlot = Math.max(...events.map(e => e.slot));
      const latestSig = events[events.length - 1].signature;

      await this.db.updateStreamCheckpoint({
        status: 'running',
        lastSlot: latestSlot,
        lastSignature: latestSig,
        totalProcessed: this.processedCount,
      });

      logger.info({
        eventsReceived: events.length,
        transfersInserted: inserted,
        latestSlot,
        totalProcessed: this.processedCount,
      }, 'Processed webhook batch');
    }
  }

  /**
   * Start the webhook server
   */
  async start(): Promise<void> {
    // Update checkpoint status
    await this.db.updateStreamCheckpoint({ status: 'running' });

    return new Promise((resolve) => {
      this.app.listen(this.port, () => {
        logger.info({ port: this.port }, 'Webhook server started');
        logger.info('Waiting for webhook events from Helius...');
        logger.info(`Health check: http://localhost:${this.port}/health`);
        resolve();
      });
    });
  }
}

/**
 * Instructions for setting up the Helius webhook
 */
function printWebhookSetupInstructions(port: number): void {
  console.log(`
================================================================================
WEBHOOK SETUP INSTRUCTIONS
================================================================================

To receive real-time token transfers, you need to register a webhook with Helius:

1. Go to https://dev.helius.xyz/webhooks

2. Create a new webhook with these settings:
   - Webhook URL: https://your-server.com/webhook
     (or use ngrok for local testing: ngrok http ${port})
   - Webhook Type: Enhanced
   - Transaction Types: TRANSFER
   - Account Addresses: Add the token mint addresses you want to track

3. For local development, use ngrok:
   $ ngrok http ${port}
   Then use the ngrok URL as your webhook URL

4. Test the webhook is working:
   $ curl http://localhost:${port}/health

================================================================================
  `);
}

// Run streaming worker if executed directly
async function main() {
  const config = getConfig();

  const db = new DatabaseClient(config.databaseUrl);
  await db.initialize();

  const worker = new StreamWorker(
    db,
    config.webhookPort,
    config.tokenMints
  );

  // Print setup instructions
  printWebhookSetupInstructions(config.webhookPort);

  // Handle graceful shutdown
  process.on('SIGTERM', async () => {
    logger.info('Received SIGTERM, shutting down...');
    await db.updateStreamCheckpoint({ status: 'stopped' });
    await db.close();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    logger.info('Received SIGINT, shutting down...');
    await db.updateStreamCheckpoint({ status: 'stopped' });
    await db.close();
    process.exit(0);
  });

  await worker.start();
}

// Only run if this file is executed directly
if (require.main === module) {
  main().catch((error) => {
    logger.error({ error }, 'Stream worker failed');
    process.exit(1);
  });
}

export { StreamWorker as default };
