// Operator-triggered, bounded live checks. Never print provider payloads/secrets.
const fs = require("node:fs");
const path = require("node:path");
const { context } = require("./test-support.cjs");
async function run() {
  const result = {
    timestamp: new Date().toISOString(),
    github: "UNVERIFIED",
    gemini: "UNVERIFIED",
    openai: "UNVERIFIED",
  };
  try {
    const data = await context()
      .load("github.ts")
      .collect("octocat", "Hello-World", AbortSignal.timeout(55000));
    result.github =
      data.repository.full_name === "octocat/Hello-World" &&
      data.commits.length > 0
        ? "PASS"
        : "FAIL";
    result.githubCommits = data.commits.length;
  } catch (error) {
    result.github = "FAIL";
    result.githubErrorCode = error.code ?? "NETWORK_OR_PROVIDER_ERROR";
  }
  const sampleReport = {
    scores: { overall: 50 },
    findings: [
      {
        id: "missing-ci",
        title: "Missing CI",
        severity: "warning",
        category: "ci",
        evidence: "No workflow found",
        explanation: "CI workflow was not detected.",
        recommendation: "Add CI",
        confidence: "medium",
      },
    ],
    caveats: [],
  };
  const geminiKey =
    process.env.GEMINI_API_KEY ||
    process.env.gemini_api_key ||
    process.env.GOOGLE_API_KEY ||
    process.env.google_api_key;
  if (geminiKey) {
    try {
      const { generateReview } = context().load("ai-review.ts");
      const review = await generateReview(
        sampleReport,
        AbortSignal.timeout(25000),
      );
      result.gemini = review ? "PASS" : "FAIL";
    } catch {
      result.gemini = "FAIL";
    }
  } else {
    result.geminiReason = "GEMINI_API_KEY is absent; no Gemini call attempted.";
  }
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL) {
    const saved = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      gemini_api_key: process.env.gemini_api_key,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
      google_api_key: process.env.google_api_key,
    };
    delete process.env.GEMINI_API_KEY;
    delete process.env.gemini_api_key;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.google_api_key;
    try {
      const { generateReview } = context().load("ai-review.ts");
      const review = await generateReview(
        sampleReport,
        AbortSignal.timeout(15000),
      );
      result.openai = review ? "PASS" : "FAIL";
    } catch {
      result.openai = "FAIL";
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v !== undefined) process.env[k] = v;
      }
    }
  } else
    result.openaiReason =
      "Credentials/model are absent; no billed call attempted.";
  fs.mkdirSync(path.resolve("MD"), { recursive: true });
  fs.writeFileSync(
    path.resolve("MD/live-integration-evidence.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
  if (
    result.github !== "PASS" ||
    result.gemini === "FAIL" ||
    result.openai === "FAIL"
  )
    process.exitCode = 1;
}
run().catch(() => {
  console.error("Integration verification failed.");
  process.exitCode = 1;
});
