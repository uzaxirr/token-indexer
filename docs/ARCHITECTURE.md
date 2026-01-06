# Building a Custom Token Transfer Index for Solana

A technical guide for engineering teams building blockchain data infrastructure.

---

## Executive Summary

This document outlines how to build a custom index for Solana token transfer data that:
- Streams new transactions in real-time
- Backfills 30 days of historical data
- Handles failures gracefully with automatic recovery

**Key tools used:**
- **Helius Enhanced Transactions API** - For historical backfill with time-based filtering
- **Helius Webhooks** - For real-time streaming of new transactions
- **PostgreSQL** - For indexed, queryable storage

---

## 1. Understanding the Problem

### What is Token Transfer Indexing?

Solana processes ~400 transactions per second. Each block contains hundreds of token transfers, but the blockchain itself is optimized for *writing* data, not *querying* it.

If you ask the blockchain "show me all USDC transfers over $10,000 in the last week," you'd need to:
1. Fetch every block from the last week
2. Parse every transaction
3. Filter for token transfers
4. Filter for USDC
5. Filter by amount

This is slow and expensive. **Indexing** solves this by:
1. Extracting relevant data once
2. Storing it in a query-optimized database
3. Keeping it updated in real-time

### The Three Challenges

| Challenge | Why It's Hard |
|-----------|---------------|
| **Real-time streaming** | Solana produces blocks every ~400ms. You need persistent connections and fast processing |
| **Historical backfill** | 30 days = ~6.5M blocks. Naive approaches hit rate limits and take days |
| **Failure recovery** | Servers crash. Networks fail. You can't afford to miss or duplicate data |

---

## 2. Recommended Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              ARCHITECTURE                               │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  ┌──────────────────────┐              ┌──────────────────────┐        │
│  │    BACKFILL JOB      │              │   STREAMING WORKER   │        │
│  │    (runs once)       │              │   (runs continuously)│        │
│  │                      │              │                      │        │
│  │  • Time-based query  │              │  • Webhook endpoint  │        │
│  │  • Pagination        │              │  • Idempotent writes │        │
│  │  • Checkpointing     │              │  • Health monitoring │        │
│  └──────────┬───────────┘              └──────────┬───────────┘        │
│             │                                     │                     │
│             │ Helius Enhanced                     │ Helius Webhooks     │
│             │ Transactions API                    │ (push model)        │
│             │                                     │                     │
│             ▼                                     ▼                     │
│  ┌──────────────────────────────────────────────────────────────┐      │
│  │                        POSTGRESQL                            │      │
│  │                                                              │      │
│  │   token_transfers            indexer_checkpoints             │      │
│  │   ├── signature (unique)     ├── backfill_progress           │      │
│  │   ├── slot                   │   └── last_pagination_token   │      │
│  │   ├── block_time             └── stream_progress             │      │
│  │   ├── source_address             └── last_slot               │      │
│  │   ├── destination_address                                    │      │
│  │   ├── mint                                                   │      │
│  │   └── amount                                                 │      │
│  │                                                              │      │
│  │   Indexes: slot, block_time, mint, addresses                 │      │
│  └──────────────────────────────────────────────────────────────┘      │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why Two Separate Processes?

**Backfill** and **streaming** have fundamentally different characteristics:

| Aspect | Backfill | Streaming |
|--------|----------|-----------|
| Run mode | One-time (or periodic) | Continuous |
| Data flow | Pull (you request) | Push (data arrives) |
| Rate | As fast as rate limits allow | Real-time (~2-3 tx/sec for major tokens) |
| Recovery | Resume from checkpoint | Replay missed events |

Separating them allows:
- Independent scaling and deployment
- Clear failure isolation
- Simpler code in each component

---

## 3. Component Deep-Dive

### 3.1 Historical Backfill

**Tool: Helius Enhanced Transactions API**

```
GET /v0/addresses/{address}/transactions
    ?api-key=xxx
    &gte-time=1704067200    # Start: 30 days ago (Unix timestamp)
    &lte-time=1706745600    # End: now
    &limit=100
    &before-signature=xxx   # Pagination cursor
```

**Why this API?**
1. **Time-based filtering** - Query exactly the range you need
2. **Pre-parsed data** - Token transfers already extracted (no parsing needed)
3. **Efficient pagination** - Cursor-based, handles millions of records
4. **Single call** - Returns full transaction data, not just signatures

**Implementation pattern:**

```typescript
async function backfillMint(mint: string, startTime: number, endTime: number) {
  let beforeSignature: string | undefined;

  while (true) {
    // Fetch batch with time filter
    const result = await helius.getTransactionsForAddress({
      address: mint,
      afterTime: startTime,
      beforeTime: endTime,
      limit: 100,
      beforeSignature,  // Pagination cursor
    });

    if (result.transactions.length === 0) break;

    // Extract and store transfers
    const transfers = parseTokenTransfers(result.transactions);
    await db.insertTransfersBatch(transfers);

    // Save checkpoint for recovery
    await db.updateCheckpoint({
      lastSignature: result.transactions.at(-1).signature,
      totalProcessed: count,
    });

    // Set cursor for next page
    beforeSignature = result.transactions.at(-1).signature;

    // Respect rate limits
    await sleep(200);
  }
}
```

**Key design decisions:**

1. **Query by mint address, not wallet** - Token mints see all transfers for that token
2. **Checkpoint after each batch** - If we crash, we resume from the last saved position
3. **Use `ON CONFLICT DO NOTHING`** - Makes inserts idempotent (safe to replay)

### 3.2 Real-Time Streaming

**Tool: Helius Webhooks**

Webhooks push data to your server as transactions occur. No polling needed.

```
POST /webhook  (your endpoint)
Content-Type: application/json

{
  "signature": "5Xz...",
  "slot": 391651323,
  "timestamp": 1704672000,
  "type": "TRANSFER",
  "tokenTransfers": [
    {
      "mint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "fromUserAccount": "7oST...",
      "toUserAccount": "FhVo...",
      "tokenAmount": 1000000
    }
  ]
}
```

**Why webhooks over WebSockets or gRPC?**

| Method | Pros | Cons | Best For |
|--------|------|------|----------|
| **Webhooks** | Simple, reliable, automatic retries | Slight latency (~1-2s) | Event-driven apps, moderate volume |
| **WebSockets** | Lower latency | Connection management | Real-time UIs |
| **gRPC (LaserStream)** | Lowest latency, highest throughput | More complex setup | Trading systems, high-frequency apps |

For a token transfer index, webhooks provide the right balance of simplicity and reliability.

**Implementation pattern:**

```typescript
app.post('/webhook', async (req, res) => {
  const events = Array.isArray(req.body) ? req.body : [req.body];

  for (const event of events) {
    if (event.tokenTransfers) {
      const transfers = event.tokenTransfers
        .filter(t => targetMints.has(t.mint))
        .map(t => ({
          signature: event.signature,
          slot: event.slot,
          blockTime: new Date(event.timestamp * 1000),
          sourceAddress: t.fromUserAccount,
          destinationAddress: t.toUserAccount,
          mint: t.mint,
          amount: t.tokenAmount.toString(),
        }));

      await db.insertTransfersBatch(transfers);
    }
  }

  // Always return 200 to acknowledge receipt
  res.status(200).send('OK');
});
```

**Key design decisions:**

1. **Always return 200** - Even on errors. Handle retries yourself via checkpoints
2. **Idempotent inserts** - Webhooks may retry. `ON CONFLICT DO NOTHING` prevents duplicates
3. **Filter by mint** - Only process tokens you care about

### 3.3 Failure Recovery

**The checkpoint pattern:**

```sql
CREATE TABLE indexer_checkpoints (
    id VARCHAR(64) PRIMARY KEY,
    checkpoint_data JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Backfill checkpoint
{
  "status": "in_progress",
  "last_pagination_token": "5Xz...",
  "last_slot": 391651323,
  "total_processed": 14500
}
```

**Recovery scenarios:**

| Failure | Recovery Strategy |
|---------|-------------------|
| Backfill crash | Read `last_pagination_token`, resume from that point |
| Webhook server crash | Helius retries failed deliveries. Idempotent inserts handle duplicates |
| Database crash | Restore from backup, re-run backfill (idempotent) |
| Network timeout | Exponential backoff with retry |

**Implementation:**

```typescript
// On startup
const checkpoint = await db.getBackfillCheckpoint();

if (checkpoint.status === 'completed') {
  console.log('Backfill already done, starting stream only');
} else if (checkpoint.status === 'in_progress') {
  console.log(`Resuming backfill from slot ${checkpoint.lastSlot}`);
  await resumeBackfill(checkpoint.lastPaginationToken);
} else {
  console.log('Starting fresh backfill');
  await startBackfill();
}
```

---

## 4. Database Schema Design

```sql
-- Main data table
CREATE TABLE token_transfers (
    id BIGSERIAL PRIMARY KEY,
    signature VARCHAR(128) NOT NULL UNIQUE,  -- Natural dedup key
    slot BIGINT NOT NULL,
    block_time TIMESTAMP WITH TIME ZONE,
    source_address VARCHAR(64) NOT NULL,
    destination_address VARCHAR(64) NOT NULL,
    mint VARCHAR(64) NOT NULL,
    amount NUMERIC(78, 0) NOT NULL,  -- Supports u256
    fee BIGINT,
    success BOOLEAN DEFAULT true,
    source VARCHAR(20) DEFAULT 'backfill',  -- 'backfill' or 'stream'
    indexed_at TIMESTAMP DEFAULT NOW()
);

-- Query optimization indexes
CREATE INDEX idx_transfers_slot ON token_transfers(slot DESC);
CREATE INDEX idx_transfers_time ON token_transfers(block_time DESC);
CREATE INDEX idx_transfers_mint ON token_transfers(mint);
CREATE INDEX idx_transfers_source ON token_transfers(source_address);
CREATE INDEX idx_transfers_dest ON token_transfers(destination_address);

-- Partial index for high-value transfers
CREATE INDEX idx_high_value ON token_transfers(amount DESC)
    WHERE amount > 1000000000000;
```

**Why these choices?**

1. **`signature` as unique key** - Blockchain signatures are globally unique. Perfect for deduplication
2. **`NUMERIC(78,0)` for amounts** - Solana tokens can have up to 9 decimals. This handles any value
3. **Descending indexes on time/slot** - Most queries want "recent first"
4. **Partial index on amount** - Speeds up "whale watching" queries without bloating the index

---

## 5. Operational Considerations

### Monitoring

```typescript
// Health endpoint
app.get('/health', async (req, res) => {
  const stats = await db.getStats();
  const checkpoint = await db.getBackfillCheckpoint();

  res.json({
    status: 'healthy',
    backfillStatus: checkpoint.status,
    totalTransfers: stats.totalTransfers,
    latestSlot: stats.latestSlot,
    lagSeconds: (Date.now() / 1000) - stats.latestBlockTime,
  });
});
```

**Key metrics to track:**
- **Lag** - Time between latest indexed block and current time
- **Insert rate** - Transfers per second being indexed
- **Error rate** - Failed API calls or database writes
- **Checkpoint freshness** - When was the last checkpoint saved?

### Scaling

| Bottleneck | Solution |
|------------|----------|
| API rate limits | Use multiple API keys, implement backoff |
| Database writes | Batch inserts, connection pooling |
| Single mint too large | Shard by time ranges |
| Too many mints | Parallelize across workers |

### Cost Estimation

| Component | Helius Cost | Notes |
|-----------|-------------|-------|
| Enhanced Transactions API | Free tier: 100K credits/day | ~1000 requests for 30 days of major token |
| Webhooks | Included in plan | No per-event cost |
| LaserStream (if needed) | Professional plan | For sub-second latency requirements |

---

## 6. Getting Started

```bash
# Clone and install
cd /Users/uzaxirr/work/solana-token-indexer
npm install

# Configure
cp .env.example .env
# Edit .env with your HELIUS_API_KEY and DATABASE_URL

# Set up database
createdb token_indexer
npm run migrate

# Run backfill (one-time)
npm run backfill

# Start streaming (continuous)
npm run stream

# Or run both with orchestration
npm start
```

---

## 7. Summary

| Challenge | Solution | Tool |
|-----------|----------|------|
| Historical backfill | Time-filtered API with pagination | Helius Enhanced Transactions |
| Real-time streaming | Push-based webhooks | Helius Webhooks |
| Failure recovery | Checkpointing + idempotent writes | PostgreSQL |
| Query performance | Proper indexing | PostgreSQL indexes |

This architecture handles millions of transfers, recovers from failures automatically, and can be extended to support additional tokens or query patterns as needed.
