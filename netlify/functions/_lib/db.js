// Shared Postgres pool — reused across warm Lambda invocations.
// Use Neon's POOLED connection string (pgbouncer) so cold bursts don't exhaust connections.
const { Pool } = require("pg");

let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 1, // one connection per function container — pgbouncer does the real pooling
      idleTimeoutMillis: 30_000,
      ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

async function q(text, params) {
  return getPool().query(text, params);
}

// Run fn inside a transaction with a dedicated client.
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { q, tx };
