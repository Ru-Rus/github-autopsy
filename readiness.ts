import { database } from "./database";
export async function readiness() {
  const proxySecret = process.env.TRUSTED_PROXY_SECRET;
  const monitoringToken = process.env.MONITORING_TOKEN;
  const distinctSecrets =
    !!proxySecret && !!monitoringToken && proxySecret !== monitoringToken;
  const checks = {
    database: false,
    schema: false,
    durability: false,
    proxy: (proxySecret?.length ?? 0) >= 32 && distinctSecrets,
    monitoring: (monitoringToken?.length ?? 0) >= 32 && distinctSecrets,
    ai: !!process.env.OPENAI_API_KEY === !!process.env.OPENAI_MODEL,
  };
  try {
    const row = (
      await database().query(
        "SELECT EXISTS(SELECT 1 FROM autopsy_schema WHERE version=1) AS schema, current_setting('fsync') = 'on' AND current_setting('full_page_writes') = 'on' AS durability, (SELECT count(*) FROM autopsy_snapshots) AS snapshots, (SELECT count(*) FROM autopsy_limits) AS limits",
      )
    ).rows[0];
    checks.database = true;
    checks.schema = row.schema === true;
    checks.durability = row.durability === true;
  } catch {
    /* Dependency diagnostics must never expose credentials. */
  }
  return { ready: Object.values(checks).every(Boolean), checks };
}
