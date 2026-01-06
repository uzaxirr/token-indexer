/**
 * Type definitions for the Solana Token Indexer
 */

// ============================================================================
// Token Transfer Types
// ============================================================================

export interface TokenTransfer {
  signature: string;
  slot: number;
  blockTime: Date | null;
  sourceAddress: string;
  destinationAddress: string;
  mint: string;
  amount: string; // String to handle large numbers
  decimals: number;
  fee: number | null;
  success: boolean;
  source: 'backfill' | 'stream';
}

// ============================================================================
// Checkpoint Types
// ============================================================================

export interface BackfillCheckpoint {
  status: 'not_started' | 'in_progress' | 'completed' | 'failed';
  lastPaginationToken: string | null;
  lastSlot: number | null;
  totalProcessed: number;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface StreamCheckpoint {
  status: 'not_started' | 'running' | 'stopped';
  lastSlot: number | null;
  lastSignature: string | null;
  totalProcessed?: number;
}

// ============================================================================
// Helius API Types
// ============================================================================

export interface HeliusTransactionResponse {
  jsonrpc: string;
  id: number;
  result: {
    data: HeliusTransaction[];
    paginationToken?: string;
  };
}

export interface HeliusTransaction {
  signature: string;
  slot: number;
  blockTime: number | null;
  meta: {
    err: any;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances: TokenBalance[];
    postTokenBalances: TokenBalance[];
  } | null;
  transaction: {
    message: {
      accountKeys: string[];
      instructions: any[];
    };
  };
}

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner: string;
  uiTokenAmount: {
    amount: string;
    decimals: number;
    uiAmount: number | null;
  };
}

// ============================================================================
// Webhook Types (Enhanced Webhooks from Helius)
// ============================================================================

export interface WebhookPayload {
  type: string;
  signature: string;
  slot: number;
  timestamp: number;
  tokenTransfers?: WebhookTokenTransfer[];
  nativeTransfers?: NativeTransfer[];
  accountData?: AccountData[];
  fee: number;
  feePayer: string;
  description?: string;
}

export interface WebhookTokenTransfer {
  fromUserAccount: string;
  toUserAccount: string;
  fromTokenAccount: string;
  toTokenAccount: string;
  tokenAmount: number;
  mint: string;
  tokenStandard: string;
}

export interface NativeTransfer {
  fromUserAccount: string;
  toUserAccount: string;
  amount: number;
}

export interface AccountData {
  account: string;
  nativeBalanceChange: number;
  tokenBalanceChanges: any[];
}

// ============================================================================
// Configuration Types
// ============================================================================

export interface IndexerConfig {
  heliusApiKey: string;
  heliusRpcUrl: string;
  databaseUrl: string;
  webhookPort: number;
  tokenMints: string[];
  backfillDays: number;
  backfillBatchSize: number;
}

// ============================================================================
// Query Result Types
// ============================================================================

export interface TransferStats {
  mint: string;
  transferCount: number;
  totalVolume: string;
  firstTransfer: Date;
  lastTransfer: Date;
  uniqueSenders: number;
  uniqueReceivers: number;
}
