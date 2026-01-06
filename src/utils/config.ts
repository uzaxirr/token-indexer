/**
 * Configuration loader
 */

import dotenv from 'dotenv';
import { IndexerConfig } from '../types';
import { logger } from './logger';

// Load environment variables
dotenv.config();

export function loadConfig(): IndexerConfig {
  const requiredEnvVars = ['HELIUS_API_KEY', 'DATABASE_URL'];

  for (const envVar of requiredEnvVars) {
    if (!process.env[envVar]) {
      logger.error(`Missing required environment variable: ${envVar}`);
      process.exit(1);
    }
  }

  const config: IndexerConfig = {
    heliusApiKey: process.env.HELIUS_API_KEY!,
    heliusRpcUrl: process.env.HELIUS_RPC_URL || `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`,
    databaseUrl: process.env.DATABASE_URL!,
    tokenMints: (process.env.TOKEN_MINTS || '').split(',').filter(Boolean),
    backfillDays: parseInt(process.env.BACKFILL_DAYS || '30', 10),
    backfillBatchSize: parseInt(process.env.BACKFILL_BATCH_SIZE || '100', 10),
    laserstreamEndpoint: process.env.LASERSTREAM_ENDPOINT,
  };

  // Default token mints if none specified (USDC, USDT, wSOL)
  if (config.tokenMints.length === 0) {
    config.tokenMints = [
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
      'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
      'So11111111111111111111111111111111111111112',   // Wrapped SOL
    ];
    logger.info('Using default token mints: USDC, USDT, wSOL');
  }

  logger.info({
    tokenMints: config.tokenMints.length,
    backfillDays: config.backfillDays,
    laserstreamEndpoint: config.laserstreamEndpoint || 'default (US East)',
  }, 'Configuration loaded');

  return config;
}

// Singleton config
let _config: IndexerConfig | null = null;

export function getConfig(): IndexerConfig {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}
