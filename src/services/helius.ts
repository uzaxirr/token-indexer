/**
 * Helius API Client
 * Handles all interactions with Helius RPC and REST APIs
 */

import {
  TokenTransfer,
} from '../types';
import { createLogger } from '../utils/logger';

const logger = createLogger('helius');

// Enhanced transaction from Helius REST API
export interface EnhancedTransaction {
  signature: string;
  slot: number;
  timestamp: number;
  fee: number;
  feePayer: string;
  type: string;
  source: string;
  description?: string;
  tokenTransfers?: Array<{
    fromUserAccount: string;
    toUserAccount: string;
    fromTokenAccount: string;
    toTokenAccount: string;
    tokenAmount: number;
    mint: string;
    tokenStandard: string;
  }>;
  nativeTransfers?: Array<{
    fromUserAccount: string;
    toUserAccount: string;
    amount: number;
  }>;
  accountData?: Array<{
    account: string;
    nativeBalanceChange: number;
    tokenBalanceChanges: any[];
  }>;
}

export class HeliusClient {
  private apiKey: string;
  private baseUrl: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
    this.baseUrl = 'https://api.helius.xyz';
  }

  /**
   * Fetch enhanced transactions for an address using REST API
   * This is the recommended method for backfilling historical data with time filtering
   */
  async getTransactionsForAddress(params: {
    address: string;
    beforeTime?: number; // Unix timestamp (seconds)
    afterTime?: number; // Unix timestamp (seconds)
    limit?: number;
    beforeSignature?: string; // For pagination
    type?: string; // Filter by transaction type
  }): Promise<{
    transactions: EnhancedTransaction[];
    hasMore: boolean;
  }> {
    const queryParams = new URLSearchParams();
    queryParams.set('api-key', this.apiKey);

    if (params.limit) {
      queryParams.set('limit', params.limit.toString());
    }

    // Time-based filters
    if (params.afterTime) {
      queryParams.set('gte-time', params.afterTime.toString());
    }
    if (params.beforeTime) {
      queryParams.set('lte-time', params.beforeTime.toString());
    }

    // Pagination
    if (params.beforeSignature) {
      queryParams.set('before-signature', params.beforeSignature);
    }

    // Transaction type filter
    if (params.type) {
      queryParams.set('type', params.type);
    }

    const url = `${this.baseUrl}/v0/addresses/${params.address}/transactions?${queryParams.toString()}`;

    logger.debug({ url: url.replace(this.apiKey, 'REDACTED') }, 'Fetching transactions');

    const response = await fetch(url);

    if (!response.ok) {
      const errorText = await response.text();
      logger.error({ status: response.status, error: errorText }, 'API request failed');
      throw new Error(`API request failed: ${response.status} - ${errorText}`);
    }

    const transactions = await response.json() as EnhancedTransaction[];

    return {
      transactions,
      hasMore: transactions.length === (params.limit || 100),
    };
  }

  /**
   * Get current slot (for synchronization) using RPC
   */
  async getCurrentSlot(): Promise<number> {
    const rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${this.apiKey}`;

    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getSlot',
        params: [],
      }),
    });

    const data = await response.json() as { result: number };
    return data.result;
  }

  /**
   * Parse token transfers from enhanced transaction
   * The REST API already parses token transfers for us!
   */
  parseTokenTransfers(
    tx: EnhancedTransaction,
    targetMints: string[]
  ): TokenTransfer[] {
    const transfers: TokenTransfer[] = [];

    // Enhanced transactions already have parsed tokenTransfers
    if (tx.tokenTransfers && tx.tokenTransfers.length > 0) {
      for (const transfer of tx.tokenTransfers) {
        // Filter by target mints if specified
        if (targetMints.length > 0 && !targetMints.includes(transfer.mint)) {
          continue;
        }

        transfers.push({
          signature: tx.signature,
          slot: tx.slot,
          blockTime: tx.timestamp ? new Date(tx.timestamp * 1000) : null,
          sourceAddress: transfer.fromUserAccount || '',
          destinationAddress: transfer.toUserAccount || '',
          mint: transfer.mint,
          amount: transfer.tokenAmount.toString(),
          decimals: 0, // Not always available in enhanced API
          fee: tx.fee,
          success: true, // Enhanced API only returns successful transactions
          source: 'backfill',
        });
      }
    }

    return transfers;
  }
}
