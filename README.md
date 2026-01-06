# Solana Token Transfer Indexer

A robust, production-ready indexer for tracking token transfers on Solana. Built with TypeScript, PostgreSQL, and Helius APIs.

## Features

- **Historical Backfill**: Fetches past 30 days of token transfers using `getTransactionsForAddress`
- **Real-time Streaming**: Receives live token transfers via Helius webhooks
- **Fault Tolerance**: Checkpoint system ensures no data loss on crashes
- **Efficient Storage**: Optimized PostgreSQL schema with proper indexing

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   ┌─────────────────┐         ┌─────────────────┐              │
│   │  Backfill Job   │         │  Webhook Server │              │
│   │  (one-time)     │         │  (always on)    │              │
│   └────────┬────────┘         └────────┬────────┘              │
│            │                           │                        │
│            │ getTransactionsForAddress │ POST /webhook          │
│            │ (paginated, time-based)   │ (real-time push)       │
│            │                           │                        │
│            ▼                           ▼                        │
│   ┌─────────────────────────────────────────────────┐          │
│   │                   PostgreSQL                    │          │
│   │  - token_transfers (main data)                  │          │
│   │  - indexer_checkpoints (recovery state)         │          │
│   └─────────────────────────────────────────────────┘          │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

## Prerequisites

- Node.js 18+
- PostgreSQL 14+
- Helius API key ([get one here](https://dev.helius.xyz/))

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Set Up Environment

```bash
cp .env.example .env
# Edit .env with your Helius API key and database URL
```

### 3. Create Database

```bash
# Create the database
createdb token_indexer

# Run migrations
npm run migrate
```

### 4. Run the Indexer

```bash
# Option 1: Run everything (backfill + streaming)
npm start

# Option 2: Run only backfill
npm run backfill

# Option 3: Run only streaming
npm run stream
```

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `HELIUS_API_KEY` | Your Helius API key | Required |
| `DATABASE_URL` | PostgreSQL connection string | Required |
| `WEBHOOK_PORT` | Port for webhook server | 3000 |
| `TOKEN_MINTS` | Comma-separated token mint addresses | USDC, USDT, wSOL |
| `BACKFILL_DAYS` | How many days to backfill | 30 |
| `BACKFILL_BATCH_SIZE` | Transactions per batch | 100 |

## Setting Up Webhooks

For real-time streaming, you need to register a webhook with Helius:

1. Go to [Helius Dashboard](https://dev.helius.xyz/webhooks)
2. Create a new webhook:
   - **URL**: Your server's public URL + `/webhook`
   - **Type**: Enhanced
   - **Transaction Types**: TRANSFER
   - **Addresses**: Your token mint addresses

For local development, use [ngrok](https://ngrok.com/):

```bash
ngrok http 3000
# Use the ngrok URL as your webhook URL
```

## API Endpoints

### Health Check
```
GET /health
```

Returns server status and processed count.

### Statistics
```
GET /stats
```

Returns indexer statistics (total transfers, unique mints, date range).

## Database Schema

### token_transfers
- `signature` - Transaction signature (unique)
- `slot` - Solana slot number
- `block_time` - Block timestamp
- `source_address` - Sender wallet
- `destination_address` - Receiver wallet
- `mint` - Token mint address
- `amount` - Transfer amount (raw)
- `decimals` - Token decimals
- `fee` - Transaction fee
- `success` - Transaction success status
- `source` - 'backfill' or 'stream'

### indexer_checkpoints
- `id` - Checkpoint identifier
- `checkpoint_data` - JSON with progress state

## Recovery

The indexer automatically recovers from crashes:

1. **Backfill**: Resumes from last pagination token
2. **Streaming**: Webhooks are idempotent (duplicate signatures ignored)

To reset and start fresh:

```sql
TRUNCATE token_transfers;
UPDATE indexer_checkpoints
SET checkpoint_data = '{"status": "not_started"}'::jsonb;
```

## Querying Data

```sql
-- Recent transfers
SELECT * FROM recent_transfers;

-- Stats by mint
SELECT * FROM transfer_stats;

-- Large transfers
SELECT * FROM token_transfers
WHERE amount > 1000000000000
ORDER BY block_time DESC;

-- Transfers for a specific wallet
SELECT * FROM token_transfers
WHERE source_address = 'YOUR_WALLET'
   OR destination_address = 'YOUR_WALLET'
ORDER BY slot DESC;
```

## Development

```bash
# Run with auto-reload
npm run dev

# Build for production
npm run build

# Run production build
npm start
```

## License

MIT
