/**
 * PostgreSQL Database Client
 * Handles connection pooling and all database operations
 */

import { Pool, PoolClient } from 'pg';
import {
  TokenTransfer,
  BackfillCheckpoint,
  StreamCheckpoint,
} from '../types';
import { logger } from '../utils/logger';

export class DatabaseClient {
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20, // Maximum connections in pool
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });

    // Log pool errors
    this.pool.on('error', (err) => {
      logger.error({ err }, 'Unexpected database pool error');
    });
  }

  /**
   * Initialize database connection and verify schema
   */
  async initialize(): Promise<void> {
    const client = await this.pool.connect();
    try {
      // Verify connection
      await client.query('SELECT NOW()');
      logger.info('Database connection established');

      // Check if tables exist
      const tableCheck = await client.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_name = 'token_transfers'
        );
      `);

      if (!tableCheck.rows[0].exists) {
        logger.warn('Tables not found. Please run migrations first: npm run migrate');
      }
    } finally {
      client.release();
    }
  }

  /**
   * Close database connection pool
   */
  async close(): Promise<void> {
    await this.pool.end();
    logger.info('Database connection pool closed');
  }

  // ============================================================================
  // Token Transfer Operations
  // ============================================================================

  /**
   * Insert a single token transfer
   */
  async insertTransfer(transfer: TokenTransfer): Promise<void> {
    const query = `
      INSERT INTO token_transfers (
        signature, slot, block_time, source_address, destination_address,
        mint, amount, decimals, fee, success, source
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT (signature) DO NOTHING
    `;

    await this.pool.query(query, [
      transfer.signature,
      transfer.slot,
      transfer.blockTime,
      transfer.sourceAddress,
      transfer.destinationAddress,
      transfer.mint,
      transfer.amount,
      transfer.decimals,
      transfer.fee,
      transfer.success,
      transfer.source,
    ]);
  }

  /**
   * Bulk insert token transfers (much faster for backfill)
   */
  async insertTransfersBatch(transfers: TokenTransfer[]): Promise<number> {
    if (transfers.length === 0) return 0;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Use COPY for maximum performance, but prepared statements work well too
      const query = `
        INSERT INTO token_transfers (
          signature, slot, block_time, source_address, destination_address,
          mint, amount, decimals, fee, success, source
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (signature) DO NOTHING
      `;

      let insertedCount = 0;
      for (const transfer of transfers) {
        const result = await client.query(query, [
          transfer.signature,
          transfer.slot,
          transfer.blockTime,
          transfer.sourceAddress,
          transfer.destinationAddress,
          transfer.mint,
          transfer.amount,
          transfer.decimals,
          transfer.fee,
          transfer.success,
          transfer.source,
        ]);
        if (result.rowCount && result.rowCount > 0) {
          insertedCount++;
        }
      }

      await client.query('COMMIT');
      return insertedCount;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get the latest slot in the database
   */
  async getLatestSlot(): Promise<number | null> {
    const result = await this.pool.query(`
      SELECT MAX(slot) as max_slot FROM token_transfers
    `);
    return result.rows[0]?.max_slot || null;
  }

  /**
   * Get transfer count by mint
   */
  async getTransferCountByMint(mint: string): Promise<number> {
    const result = await this.pool.query(
      'SELECT COUNT(*) as count FROM token_transfers WHERE mint = $1',
      [mint]
    );
    return parseInt(result.rows[0].count, 10);
  }

  /**
   * Get recent transfers
   */
  async getRecentTransfers(limit: number = 100): Promise<TokenTransfer[]> {
    const result = await this.pool.query(`
      SELECT
        signature, slot, block_time as "blockTime",
        source_address as "sourceAddress",
        destination_address as "destinationAddress",
        mint, amount, decimals, fee, success, source
      FROM token_transfers
      ORDER BY slot DESC
      LIMIT $1
    `, [limit]);
    return result.rows;
  }

  // ============================================================================
  // Checkpoint Operations
  // ============================================================================

  /**
   * Get backfill checkpoint
   */
  async getBackfillCheckpoint(): Promise<BackfillCheckpoint> {
    const result = await this.pool.query(`
      SELECT checkpoint_data FROM indexer_checkpoints WHERE id = 'backfill_progress'
    `);

    if (result.rows.length === 0) {
      return {
        status: 'not_started',
        lastPaginationToken: null,
        lastSlot: null,
        totalProcessed: 0,
      };
    }

    const data = result.rows[0].checkpoint_data;
    return {
      status: data.status || 'not_started',
      lastPaginationToken: data.last_pagination_token || null,
      lastSlot: data.last_slot || null,
      totalProcessed: data.total_processed || 0,
      startedAt: data.started_at,
      completedAt: data.completed_at,
      error: data.error,
    };
  }

  /**
   * Update backfill checkpoint
   */
  async updateBackfillCheckpoint(checkpoint: Partial<BackfillCheckpoint>): Promise<void> {
    const updateData: Record<string, any> = {};

    if (checkpoint.status !== undefined) updateData.status = checkpoint.status;
    if (checkpoint.lastPaginationToken !== undefined) updateData.last_pagination_token = checkpoint.lastPaginationToken;
    if (checkpoint.lastSlot !== undefined) updateData.last_slot = checkpoint.lastSlot;
    if (checkpoint.totalProcessed !== undefined) updateData.total_processed = checkpoint.totalProcessed;
    if (checkpoint.startedAt !== undefined) updateData.started_at = checkpoint.startedAt;
    if (checkpoint.completedAt !== undefined) updateData.completed_at = checkpoint.completedAt;
    if (checkpoint.error !== undefined) updateData.error = checkpoint.error;

    await this.pool.query(`
      UPDATE indexer_checkpoints
      SET checkpoint_data = checkpoint_data || $1::jsonb,
          updated_at = NOW()
      WHERE id = 'backfill_progress'
    `, [JSON.stringify(updateData)]);
  }

  /**
   * Get stream checkpoint
   */
  async getStreamCheckpoint(): Promise<StreamCheckpoint> {
    const result = await this.pool.query(`
      SELECT checkpoint_data FROM indexer_checkpoints WHERE id = 'stream_progress'
    `);

    if (result.rows.length === 0) {
      return {
        status: 'not_started',
        lastSlot: null,
        lastSignature: null,
      };
    }

    const data = result.rows[0].checkpoint_data;
    return {
      status: data.status || 'not_started',
      lastSlot: data.last_slot || null,
      lastSignature: data.last_signature || null,
      totalProcessed: data.total_processed || 0,
    };
  }

  /**
   * Update stream checkpoint
   */
  async updateStreamCheckpoint(checkpoint: Partial<StreamCheckpoint>): Promise<void> {
    const updateData: Record<string, any> = {};

    if (checkpoint.status !== undefined) updateData.status = checkpoint.status;
    if (checkpoint.lastSlot !== undefined) updateData.last_slot = checkpoint.lastSlot;
    if (checkpoint.lastSignature !== undefined) updateData.last_signature = checkpoint.lastSignature;
    if (checkpoint.totalProcessed !== undefined) updateData.total_processed = checkpoint.totalProcessed;

    await this.pool.query(`
      UPDATE indexer_checkpoints
      SET checkpoint_data = checkpoint_data || $1::jsonb,
          updated_at = NOW()
      WHERE id = 'stream_progress'
    `, [JSON.stringify(updateData)]);
  }

  /**
   * Reset all checkpoints (use with caution!)
   */
  async resetCheckpoints(): Promise<void> {
    await this.pool.query(`
      UPDATE indexer_checkpoints
      SET checkpoint_data = '{"status": "not_started", "last_pagination_token": null, "last_slot": null, "total_processed": 0}'::jsonb,
          updated_at = NOW()
      WHERE id IN ('backfill_progress', 'stream_progress')
    `);
  }

  // ============================================================================
  // Stats & Monitoring
  // ============================================================================

  /**
   * Get indexer statistics
   */
  async getStats(): Promise<{
    totalTransfers: number;
    uniqueMints: number;
    latestSlot: number | null;
    oldestSlot: number | null;
    dateRange: { oldest: Date | null; newest: Date | null };
  }> {
    const result = await this.pool.query(`
      SELECT
        COUNT(*) as total_transfers,
        COUNT(DISTINCT mint) as unique_mints,
        MAX(slot) as latest_slot,
        MIN(slot) as oldest_slot,
        MIN(block_time) as oldest_time,
        MAX(block_time) as newest_time
      FROM token_transfers
    `);

    const row = result.rows[0];
    return {
      totalTransfers: parseInt(row.total_transfers, 10),
      uniqueMints: parseInt(row.unique_mints, 10),
      latestSlot: row.latest_slot,
      oldestSlot: row.oldest_slot,
      dateRange: {
        oldest: row.oldest_time,
        newest: row.newest_time,
      },
    };
  }
}
