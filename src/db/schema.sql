-- Token Transfer Indexer Database Schema
-- Run this to set up your PostgreSQL database

-- Create the database (run separately if needed)
-- CREATE DATABASE token_indexer;

-- Token transfers table - stores all indexed token transfers
CREATE TABLE IF NOT EXISTS token_transfers (
    id BIGSERIAL PRIMARY KEY,

    -- Transaction identification
    signature VARCHAR(128) NOT NULL UNIQUE,
    slot BIGINT NOT NULL,
    block_time TIMESTAMP WITH TIME ZONE,

    -- Transfer details
    source_address VARCHAR(64) NOT NULL,
    destination_address VARCHAR(64) NOT NULL,
    mint VARCHAR(64) NOT NULL,
    amount NUMERIC(78, 0) NOT NULL,  -- u256 max for token amounts
    decimals SMALLINT NOT NULL DEFAULT 0,

    -- Transaction metadata
    fee BIGINT,
    success BOOLEAN NOT NULL DEFAULT true,

    -- Indexer metadata
    indexed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    source VARCHAR(20) NOT NULL DEFAULT 'backfill'  -- 'backfill' or 'stream'
);

-- Indexes for common query patterns
CREATE INDEX IF NOT EXISTS idx_transfers_slot ON token_transfers(slot DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_block_time ON token_transfers(block_time DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_mint ON token_transfers(mint);
CREATE INDEX IF NOT EXISTS idx_transfers_source ON token_transfers(source_address);
CREATE INDEX IF NOT EXISTS idx_transfers_destination ON token_transfers(destination_address);

-- Composite index for address lookups (either side of transfer)
CREATE INDEX IF NOT EXISTS idx_transfers_addresses ON token_transfers(source_address, destination_address);

-- Partial index for high-value transfers (example: > 1M units)
CREATE INDEX IF NOT EXISTS idx_transfers_high_value ON token_transfers(amount DESC)
    WHERE amount > 1000000000000;

-- Indexer checkpoints table - tracks progress for recovery
CREATE TABLE IF NOT EXISTS indexer_checkpoints (
    id VARCHAR(64) PRIMARY KEY,

    -- Checkpoint data (flexible JSON for different checkpoint types)
    checkpoint_data JSONB NOT NULL,

    -- Metadata
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Predefined checkpoint records
INSERT INTO indexer_checkpoints (id, checkpoint_data) VALUES
    ('backfill_progress', '{"status": "not_started", "last_pagination_token": null, "last_slot": null, "total_processed": 0}'),
    ('stream_progress', '{"status": "not_started", "last_slot": null, "last_signature": null}')
ON CONFLICT (id) DO NOTHING;

-- Function to update checkpoint
CREATE OR REPLACE FUNCTION update_checkpoint(
    checkpoint_id VARCHAR(64),
    new_data JSONB
) RETURNS VOID AS $$
BEGIN
    UPDATE indexer_checkpoints
    SET checkpoint_data = checkpoint_data || new_data,
        updated_at = NOW()
    WHERE id = checkpoint_id;
END;
$$ LANGUAGE plpgsql;

-- View for transfer statistics
CREATE OR REPLACE VIEW transfer_stats AS
SELECT
    mint,
    COUNT(*) as transfer_count,
    SUM(amount) as total_volume,
    MIN(block_time) as first_transfer,
    MAX(block_time) as last_transfer,
    COUNT(DISTINCT source_address) as unique_senders,
    COUNT(DISTINCT destination_address) as unique_receivers
FROM token_transfers
WHERE success = true
GROUP BY mint;

-- View for recent transfers
CREATE OR REPLACE VIEW recent_transfers AS
SELECT *
FROM token_transfers
ORDER BY slot DESC
LIMIT 1000;
