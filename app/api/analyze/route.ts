import { NextResponse } from "next/server";
import type { Report } from "@/types";
import { collect } from "@/github";
import { analyze } from "@/analyze";
import { reportCache } from "@/report-cache";
import { snapshotStore } from "@/snapshot-store";
import { generateReview } from "@/ai-review";
import { readJSON } from "@/bounded-json";
import { limiter } from "@/rate-limit";
import { event, repositoryTag } from "@/observability";
import { randomUUID } from "node:crypto";
class InputError extends Error {}
function parse(value: unknown) {
  if (typeof value !== "string" || value.length > 500)
    throw new InputError("Enter a GitHub URL or owner/repository.");
  let parts: string[];
  if (/^https?:\/\//i.test(value.trim())) {
    let u: URL;
    try {
      u = new URL(value.trim());
    } catch {
      throw new InputError("That URL is not valid.");
    }
    if (
      u.protocol !== "https:" ||
      u.hostname.toLowerCase() !== "github.com" ||
      u.username ||
      u.password ||
      u.port
    )
      throw new InputError("Use a public https://github.com repository URL.");
    parts = u.pathname.split("/").filter(Boolean);
    if (parts.length === 2) parts[1] = parts[1].replace(/\.git$/i, "");
  } else parts = value.trim().split("/");
  if (
    parts.length !== 2 ||
    parts.some(
      (x) => !/^[A-Za-z0-9._-]{1,100}$/.test(x) || x === "." || x === "..",
    )
  )
    throw new InputError(
      "Enter a URL like https://github.com/owner/repository.",
    );
  return parts;
}
export const maxDuration = 100;
interface InFlightAnalysis {
  promise: Promise<Report>;
  controller: AbortController;
  waiters: number;
}
const inFlight = new Map<string, InFlightAnalysis>();

function awaitInFlight(
  entry: InFlightAnalysis,
  callerSignal: AbortSignal,
): Promise<Report> {
  if (callerSignal.aborted) {
    return Promise.reject(
      callerSignal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }
  entry.waiters++;
  return new Promise<Report>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.waiters--;
      if (entry.waiters <= 0) {
        entry.controller.abort(callerSignal.reason);
      }
      reject(callerSignal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (report) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        entry.waiters--;
        resolve(report);
      },
      (error) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        entry.waiters--;
        reject(error);
      },
    );
  });
}

function throttled(retry: number) {
  event("request_throttled", { retrySeconds: retry });
  return NextResponse.json(
    { error: "Request or provider budget exhausted. Please retry later." },
    { status: 429, headers: { "Retry-After": String(retry) } },
  );
}
export async function POST(req: Request) {
  const requestId = randomUUID(),
    started = Date.now();
  try {
    const retry = await limiter.request(req, "analysis");
    if (retry) return throttled(retry);
    const body = await readJSON(req);
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new InputError("Request body must be a JSON object.");
    const [owner, name] = parse((body as { repository?: unknown }).repository);
    const key = `${owner}/${name}`.toLowerCase();
    const cached = reportCache.get(key);
    if (cached) {
      event("analysis_cached", { requestId, repository: repositoryTag(key) });
      return NextResponse.json(cached);
    }

    const existing = inFlight.get(key);
    if (existing) {
      const ongoing = await awaitInFlight(existing, req.signal);
      return NextResponse.json(ongoing);
    }

    const quota = await limiter.analysis();
    if (quota) return throttled(quota);

    const taskController = new AbortController();
    const runAnalysis = async (): Promise<Report> => {
      event("analysis_started", { requestId, repository: repositoryTag(key) });
      const signal = AbortSignal.any([
        taskController.signal,
        AbortSignal.timeout(95_000),
      ]);
      const data = await collect(owner, name, signal);
      const report = await analyze(data, owner, name, signal);

      // Check if previous snapshot for identical commit revision already has an AI review
      try {
        const history = await snapshotStore.list(key);
        const match = history.find((h) => h.revision && h.revision === report.revision);
        if (match) {
          const prev = await snapshotStore.get(match.id);
          if (prev?.aiReview) {
            report.aiReview = prev.aiReview;
          }
        }
      } catch {
        // Non-critical cache lookup failure
      }

      if (!report.aiReview) {
        try {
          const hasAI =
            (process.env.GEMINI_API_KEY ||
              process.env.gemini_api_key ||
              process.env.GOOGLE_API_KEY ||
              process.env.google_api_key ||
              (process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL)) &&
            report.findings.length;
          if (hasAI) {
            const quota = await limiter.ai();
            if (quota) throw new Error("AI provider budget exhausted.");
          }
          report.aiReview = await generateReview(report, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          report.caveats.push(
            "AI review is unavailable; deterministic scores and findings remain available.",
          );
          event("ai_review_unavailable", { requestId });
        }
      }

      try {
        report.snapshotId = await snapshotStore.save(report);
        if (report.snapshotId)
          report.history = await snapshotStore.list(report.repository.full_name);
        if (!report.snapshotId)
          report.caveats.push(
            "Persistent storage is not configured; share links rerun analysis and may reuse a report cached for up to one minute.",
          );
      } catch {
        report.caveats.push(
          "Persistent snapshot storage is unavailable; this report can still be exported and shared as a fresh analysis.",
        );
        event("snapshot_save_failed", { requestId });
      }

      reportCache.set(key, report);
      event("analysis_completed", {
        requestId,
        durationMs: Date.now() - started,
        snapshotSaved: !!report.snapshotId,
      });
      return report;
    };

    const entry: InFlightAnalysis = {
      promise: runAnalysis().finally(() => {
        if (inFlight.get(key) === entry) inFlight.delete(key);
      }),
      controller: taskController,
      waiters: 0,
    };
    inFlight.set(key, entry);
    // Prevent unhandled rejection if all callers detach before promise settles
    entry.promise.catch(() => undefined);
    const result = await awaitInFlight(entry, req.signal);
    return NextResponse.json(result);
  } catch (e) {
    const known = (e as { status?: number })?.status,
      timeout = e instanceof Error && e.name === "TimeoutError",
      status =
        known ??
        (e instanceof InputError || e instanceof SyntaxError
          ? 400
          : timeout
            ? 504
            : 503),
      message = timeout
        ? "GitHub request timed out. Please retry."
        : e instanceof Error &&
            (known || e instanceof InputError || e instanceof SyntaxError)
          ? e.message
          : "Analysis dependency unavailable. Please retry.";
    event("analysis_failed", {
      requestId,
      status,
      durationMs: Date.now() - started,
    });
    const retryAfter = (e as { retryAfter?: number })?.retryAfter;
    return NextResponse.json(
      { error: message },
      {
        status,
        headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined,
      },
    );
  }
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("snapshot");
  if (!id || !/^[a-f0-9]{64}$/.test(id))
    return NextResponse.json(
      { error: "Invalid snapshot ID." },
      { status: 400 },
    );
  try {
    const retry = await limiter.request(req, "snapshot");
    if (retry) return throttled(retry);
    const report = await snapshotStore.get(id);
    if (!report)
      return NextResponse.json(
        { error: "Snapshot not found." },
        { status: 404 },
      );
    return NextResponse.json({
      ...report,
      snapshotId: id,
      history: await snapshotStore.list(report.repository.full_name),
    });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 503;
    event("snapshot_read_failed", { status });
    return NextResponse.json(
      { error: "Snapshot access is unavailable. Please retry." },
      { status },
    );
  }
}
