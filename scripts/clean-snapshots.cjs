const { Pool } = require("pg");

function redactDatabaseError(message, databaseUrl) {
  let safe = String(message || "Database maintenance failed.");
  if (databaseUrl) {
    safe = safe.replaceAll(databaseUrl, "[database URL]");
    try {
      const password = decodeURIComponent(new URL(databaseUrl).password);
      if (password) safe = safe.replaceAll(password, "[password]");
    } catch {
      // Ignore malformed URLs during redaction
    }
  }
  return safe;
}

async function cleanSnapshots(
  daysToKeep = 90,
  maxCount = 1000,
  options = {},
) {
  const databaseUrl = options.connectionString ?? process.env.DATABASE_URL;
  if (!options.pool && !databaseUrl) {
    throw new Error("DATABASE_URL must be set.");
  }

  const ownsPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 5000,
    });
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;

  const client = await pool.connect();
  try {
    log(
      `Starting snapshot cleanup (retention: ${daysToKeep} days, max capacity: ${maxCount})...`,
    );

    // 1. Delete snapshots older than daysToKeep
    const timeResult = await client.query(
      "DELETE FROM autopsy_snapshots WHERE analyzed_at < NOW() - make_interval(days => $1) RETURNING id",
      [daysToKeep],
    );
    log(
      `Pruned ${timeResult.rowCount} expired snapshot(s) older than ${daysToKeep} days.`,
    );

    // 2. If count exceeds maxCount, prune oldest excess snapshots
    const countResult = await client.query(
      "SELECT count(*) AS count FROM autopsy_snapshots",
    );
    const currentCount = parseInt(countResult.rows[0].count, 10);

    let excessPruned = 0;
    if (currentCount > maxCount) {
      const excess = currentCount - maxCount;
      const excessResult = await client.query(
        `DELETE FROM autopsy_snapshots
         WHERE id IN (
           SELECT id FROM autopsy_snapshots
           ORDER BY analyzed_at ASC, id ASC
           LIMIT $1
         ) RETURNING id`,
        [excess],
      );
      excessPruned = excessResult.rowCount ?? 0;
      log(
        `Pruned ${excessPruned} excess snapshot(s) to maintain capacity.`,
      );
    }

    // 3. Clean up expired autopsy_limits rate limiting keys
    const limitsResult = await client.query(
      "DELETE FROM autopsy_limits WHERE reset_at < NOW() RETURNING key",
    );
    log(
      `Cleared ${limitsResult.rowCount} expired rate limit tracker(s).`,
    );

    log("Database maintenance completed successfully.");
    return {
      expiredSnapshots: timeResult.rowCount ?? 0,
      excessSnapshots: excessPruned,
      expiredLimits: limitsResult.rowCount ?? 0,
    };
  } catch (error) {
    logError(
      "Database maintenance error:",
      redactDatabaseError(error?.message, databaseUrl),
    );
    process.exitCode = 1;
    if (options.rethrow) throw error;
  } finally {
    client.release();
    if (ownsPool) await pool.end();
  }
}

if (require.main === module) {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL must be set.");
    process.exit(1);
  }
  const days = parseInt(process.env.RETENTION_DAYS || "90", 10);
  const max = parseInt(process.env.MAX_SNAPSHOTS || "1000", 10);
  cleanSnapshots(days, max);
}

module.exports = { cleanSnapshots, redactDatabaseError };
