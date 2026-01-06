/**
 * LaserStream Streaming Worker
 * Uses Helius LaserStream gRPC for real-time token transfer streaming
 *
 * Advantages over webhooks:
 * - Lower latency (sub-second vs 1-2s)
 * - Historical replay (catch up on missed data from last ~20 min)
 * - Built-in reconnection
 * - No need for public endpoint
 */

import {
  subscribe,
  CommitmentLevel,
  LaserstreamConfig,
  SubscribeRequest,
} from 'helius-laserstream';
import bs58 from 'bs58';
import { DatabaseClient } from './db/client';
import { TokenTransfer } from './types';
import { getConfig } from './utils/config';
import { createLogger } from './utils/logger';

const logger = createLogger('laserstream');

// Token Program IDs
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export class LaserStreamWorker {
  private db: DatabaseClient;
  private config: LaserstreamConfig;
  private tokenMints: Set<string>;
  private processedCount: number = 0;
  private lastSlot: number = 0;

  constructor(
    db: DatabaseClient,
    apiKey: string,
    tokenMints: string[],
    endpoint?: string
  ) {
    this.db = db;
    this.tokenMints = new Set(tokenMints);
    this.config = {
      apiKey,
      // Choose closest region: ewr (US East), ams (Europe), sin (Asia)
      endpoint: endpoint || 'https://laserstream-mainnet-ewr.helius-rpc.com',
    };
  }

  /**
   * Start streaming token transfers
   */
  async start(): Promise<void> {
    logger.info({
      endpoint: this.config.endpoint,
      tokenMints: Array.from(this.tokenMints),
    }, 'Starting LaserStream worker');

    // Get last known slot for potential replay
    const checkpoint = await this.db.getStreamCheckpoint();
    const fromSlot = checkpoint.lastSlot ? String(checkpoint.lastSlot) : undefined;

    if (fromSlot) {
      logger.info({ fromSlot }, 'Resuming from last checkpoint slot');
    }

    // Build subscription request
    const subscriptionRequest: SubscribeRequest = {
      // Subscribe to transactions involving our token mints
      transactions: {
        tokenTransfers: {
          vote: false,           // Ignore vote transactions
          failed: false,         // Only successful transactions
          accountInclude: Array.from(this.tokenMints),  // Filter by token mints
          accountExclude: [],
          accountRequired: [],
        },
      },
      // Also watch token program accounts for transfer detection
      accounts: {
        tokenAccounts: {
          owner: [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID],
          account: [],
          filters: [],
        },
      },
      // Configuration
      commitment: CommitmentLevel.CONFIRMED,
      accountsDataSlice: [],
      slots: {},
      blocks: {},
      blocksMeta: {},
      entry: {},
      transactionsStatus: {},
    };

    // Update checkpoint to running
    await this.db.updateStreamCheckpoint({ status: 'running' });

    // Start streaming with automatic reconnection
    try {
      await subscribe(
        this.config,
        subscriptionRequest,
        async (data) => {
          await this.handleUpdate(data);
        },
        async (error) => {
          logger.error({ error }, 'Stream error');
          // LaserStream SDK handles reconnection automatically
        }
      );
    } catch (error) {
      logger.error({ error }, 'Failed to start stream');
      await this.db.updateStreamCheckpoint({ status: 'stopped' });
      throw error;
    }
  }

  /**
   * Handle incoming stream update
   */
  private async handleUpdate(data: any): Promise<void> {
    try {
      // Handle transaction updates
      if (data.transaction) {
        await this.handleTransaction(data.transaction);
      }

      // Handle account updates (for balance change detection)
      if (data.account) {
        // Account updates can be used for more granular tracking
        // For now, we focus on transactions
      }

      // Handle slot updates (for checkpoint)
      if (data.slot) {
        this.lastSlot = Number(data.slot.slot);
      }
    } catch (error) {
      logger.error({ error }, 'Error handling update');
    }
  }

  /**
   * Handle transaction update and extract token transfers
   */
  private async handleTransaction(txData: any): Promise<void> {
    const tx = txData.transaction;
    if (!tx) return;

    const signature = bs58.encode(tx.signature);
    const slot = Number(txData.slot);
    const blockTime = txData.blockTime
      ? new Date(Number(txData.blockTime) * 1000)
      : null;

    // Parse token transfers from the transaction
    const transfers = this.parseTokenTransfers(tx, signature, slot, blockTime);

    if (transfers.length > 0) {
      const inserted = await this.db.insertTransfersBatch(transfers);
      this.processedCount += inserted;

      // Update checkpoint
      await this.db.updateStreamCheckpoint({
        lastSlot: slot,
        lastSignature: signature,
        totalProcessed: this.processedCount,
      });

      logger.info({
        signature: signature.substring(0, 16) + '...',
        slot,
        transfersFound: transfers.length,
        inserted,
        totalProcessed: this.processedCount,
      }, 'Processed transaction');
    }
  }

  /**
   * Parse token transfers from raw transaction data
   */
  private parseTokenTransfers(
    tx: any,
    signature: string,
    slot: number,
    blockTime: Date | null
  ): TokenTransfer[] {
    const transfers: TokenTransfer[] = [];

    if (!tx.meta) return transfers;

    const preBalances = tx.meta.preTokenBalances || [];
    const postBalances = tx.meta.postTokenBalances || [];

    // Create maps for balance comparison
    const preMap = new Map<string, any>();
    const postMap = new Map<string, any>();

    for (const bal of preBalances) {
      const key = `${bal.accountIndex}-${bal.mint}`;
      preMap.set(key, bal);
    }

    for (const bal of postBalances) {
      const key = `${bal.accountIndex}-${bal.mint}`;
      postMap.set(key, bal);
    }

    // Track balance changes by mint and owner
    const changes = new Map<string, Map<string, bigint>>();

    const allKeys = new Set([...preMap.keys(), ...postMap.keys()]);

    for (const key of allKeys) {
      const pre = preMap.get(key);
      const post = postMap.get(key);

      const mint = pre?.mint || post?.mint;
      const owner = pre?.owner || post?.owner;

      if (!mint || !owner) continue;

      // Filter by target mints
      if (this.tokenMints.size > 0 && !this.tokenMints.has(mint)) continue;

      const preAmount = BigInt(pre?.uiTokenAmount?.amount || '0');
      const postAmount = BigInt(post?.uiTokenAmount?.amount || '0');
      const change = postAmount - preAmount;

      if (change === 0n) continue;

      if (!changes.has(mint)) {
        changes.set(mint, new Map());
      }
      changes.get(mint)!.set(owner, change);
    }

    // Convert balance changes to transfers
    for (const [mint, ownerChanges] of changes) {
      const senders: { owner: string; amount: bigint }[] = [];
      const receivers: { owner: string; amount: bigint }[] = [];

      for (const [owner, change] of ownerChanges) {
        if (change < 0n) {
          senders.push({ owner, amount: -change });
        } else if (change > 0n) {
          receivers.push({ owner, amount: change });
        }
      }

      // Match senders with receivers
      if (senders.length === 1 && receivers.length === 1) {
        transfers.push({
          signature,
          slot,
          blockTime,
          sourceAddress: senders[0].owner,
          destinationAddress: receivers[0].owner,
          mint,
          amount: senders[0].amount.toString(),
          decimals: 0,
          fee: Number(tx.meta.fee || 0),
          success: tx.meta.err === null,
          source: 'stream',
        });
      } else {
        // Complex case: multiple senders/receivers
        for (const sender of senders) {
          for (const receiver of receivers) {
            const amount = sender.amount < receiver.amount
              ? sender.amount
              : receiver.amount;

            if (amount > 0n) {
              transfers.push({
                signature,
                slot,
                blockTime,
                sourceAddress: sender.owner,
                destinationAddress: receiver.owner,
                mint,
                amount: amount.toString(),
                decimals: 0,
                fee: Number(tx.meta.fee || 0),
                success: tx.meta.err === null,
                source: 'stream',
              });
            }
          }
        }
      }
    }

    return transfers;
  }

  /**
   * Get current stats
   */
  getStats() {
    return {
      processedCount: this.processedCount,
      lastSlot: this.lastSlot,
      tokenMints: Array.from(this.tokenMints),
    };
  }
}

// Run if executed directly
async function main() {
  const config = getConfig();

  const db = new DatabaseClient(config.databaseUrl);
  await db.initialize();

  const worker = new LaserStreamWorker(
    db,
    config.heliusApiKey,
    config.tokenMints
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

  logger.info('Starting LaserStream worker...');
  logger.info('Press Ctrl+C to stop');

  await worker.start();
}

if (require.main === module) {
  main().catch((error) => {
    logger.error({ error }, 'LaserStream worker failed');
    process.exit(1);
  });
}
