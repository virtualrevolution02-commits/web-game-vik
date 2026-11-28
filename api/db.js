const { Pool } = require('pg');

const FALLBACK_DB_URL =
    'postgresql://neondb_owner:npg_1hkz5PdCQrvX@ep-patient-moon-a1j11h00-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

const connectionString = process.env.DATABASE_URL || FALLBACK_DB_URL;

if (!process.env.DATABASE_URL) {
    console.warn('WARNING: DATABASE_URL env var is not set; using fallback connection string.');
}

// Serverless-safe pool configuration for Neon pooler under 500+ user spikes.
// Keeping max connections low per lambda prevents exhausting Neon pooler limits.
const pool = new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 2),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
});

let schemaPromise = null;
let schemaReady = false;

async function ensureSchema() {
    if (schemaReady) return;
    if (!schemaPromise) {
        schemaPromise = (async () => {
            const client = await pool.connect();
            try {
                await client.query(`
                    CREATE TABLE IF NOT EXISTS users (
                        id SERIAL PRIMARY KEY,
                        name VARCHAR(100),
                        email VARCHAR(255) UNIQUE NOT NULL,
                        password_hash VARCHAR(255) NOT NULL,
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS leaderboard (
                        id SERIAL PRIMARY KEY,
                        driver_key VARCHAR(128) UNIQUE NOT NULL,
                        driver_name VARCHAR(100) NOT NULL,
                        best_distance INTEGER NOT NULL DEFAULT 0,
                        top_speed INTEGER NOT NULL DEFAULT 0,
                        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE INDEX IF NOT EXISTS idx_leaderboard_best_distance
                        ON leaderboard (best_distance DESC);

                    CREATE INDEX IF NOT EXISTS idx_leaderboard_updated_at
                        ON leaderboard (updated_at DESC);
                `);
                schemaReady = true;
            } finally {
                client.release();
                schemaPromise = null;
            }
        })();
    }
    return schemaPromise;
}

async function query(text, params) {
    try {
        return await pool.query(text, params);
    } catch (err) {
        // Auto-initialize tables only on missing-relation error (42P01),
        // avoiding DDL overhead on every serverless cold start.
        if (err && err.code === '42P01' && !schemaReady) {
            await ensureSchema();
            return pool.query(text, params);
        }
        throw err;
    }
}

module.exports = {
    query,
    ensureSchema,
    pool,
};
