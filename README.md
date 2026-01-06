# Solana Token Transfer Indexer

A robust, production-ready indexer for tracking token transfers on Solana. Built with TypeScript, PostgreSQL, and Helius APIs.

- **Historical Backfill**: Fetches past 30 days of token transfers using Helius Enhanced Transactions API
- **Real-time Streaming**: Receives live token transfers via Helius LaserStream (gRPC)

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│            sc                                                     │
│   ┌─────────────────┐         ┌─────────────────┐              │
│   │  Backfill Job   │         │  LaserStream    │              │
│   │  (one-time)     │         │  (always on)    │              │
│   └────────┬────────┘         └────────┬────────┘              │
│            │                           │                        │
│            │ Enhanced Transactions     │ gRPC streaming         │
│            │ API (REST, paginated)     │ (sub-second latency)   │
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
| `TOKEN_MINTS` | Comma-separated token mint addresses | USDC, USDT, wSOL |
| `BACKFILL_DAYS` | How many days to backfill | 30 |
| `BACKFILL_BATCH_SIZE` | Transactions per batch | 100 |
| `LASERSTREAM_ENDPOINT` | LaserStream region endpoint | US East (ewr) |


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
