
import pg from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 3000,
  statement_timeout: 4000,
  options: '-c search_path=pg_catalog,tv',
});

pool.on('error', () => {
  console.error('Idle PostgreSQL connection lost');
});
