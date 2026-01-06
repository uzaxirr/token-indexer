/**
 * Database Migration Script
 * Runs the schema.sql to set up the database tables
 */

import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import { getConfig } from '../utils/config';
import { createLogger } from '../utils/logger';

const logger = createLogger('migrate');

async function runMigration(): Promise<void> {
  const config = getConfig();

  const pool = new Pool({
    connectionString: config.databaseUrl,
  });

  try {
    // Read the schema file
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf-8');

    logger.info('Running database migration...');

    // Execute the schema
    await pool.query(schema);

    logger.info('Migration completed successfully!');

    // Verify tables were created
    const result = await pool.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      AND table_name IN ('token_transfers', 'indexer_checkpoints')
    `);

    logger.info({
      tables: result.rows.map(r => r.table_name),
    }, 'Verified tables exist');

  } catch (error) {
    logger.error({ error }, 'Migration failed');
    throw error;
  } finally {
    await pool.end();
  }
}

// Run if executed directly
if (require.main === module) {
  runMigration()
    .then(() => {
      console.log('Migration complete!');
      process.exit(0);
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exit(1);
    });
}

export { runMigration };
