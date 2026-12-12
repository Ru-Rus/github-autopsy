function validate(env) {
  const missing = [
    "DATABASE_URL",
    "TRUSTED_PROXY_SECRET",
    "MONITORING_TOKEN",
  ].filter((name) => !env[name]);
  if (missing.length)
    throw new Error("Missing required settings: " + missing.join(", "));
  const dbUrl = new URL(env.DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(dbUrl.protocol))
    throw new Error("DATABASE_URL must use PostgreSQL.");
  if (decodeURIComponent(dbUrl.password) === "CHANGE_ME")
    throw new Error(
      "DATABASE_URL must not use the example placeholder password.",
    );
  for (const name of ["TRUSTED_PROXY_SECRET", "MONITORING_TOKEN"])
    if (env[name].length < 32 || !/^[A-Za-z0-9_-]+$/.test(env[name]))
      throw new Error(name + " must contain at least 32 URL-safe characters.");
  if (env.TRUSTED_PROXY_SECRET === env.MONITORING_TOKEN)
    throw new Error(
      "TRUSTED_PROXY_SECRET and MONITORING_TOKEN must be distinct.",
    );
  if (!!env.OPENAI_API_KEY !== !!env.OPENAI_MODEL)
    throw new Error(
      "OPENAI_API_KEY and OPENAI_MODEL must be configured together.",
    );
  for (const name of [
    "GITHUB_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENAI_API_KEY",
  ]) {
    if (env[name] && /\s/.test(env[name]))
      throw new Error(name + " must not contain whitespace.");
  }
  return true;
}
module.exports = { validate };
if (require.main === module) {
  try {
    validate(process.env);
    console.log("Production environment configuration is valid.");
  } catch (error) {
    console.error(
      error.message.startsWith("Invalid URL")
        ? "DATABASE_URL is invalid."
        : error.message,
    );
    process.exitCode = 1;
  }
}
