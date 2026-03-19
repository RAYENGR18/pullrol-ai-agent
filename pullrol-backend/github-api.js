// github-api.js — Pullrol GitHub API Integration
// Handles all GitHub REST API calls: submit reviews, post comments, get PR info
// Token NEVER leaves the backend — stored in .env only

const GITHUB_API = "https://api.github.com";

function githubHeaders() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set in .env");
  return {
    "Authorization":        `Bearer ${token}`,
    "Accept":               "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type":         "application/json",
    "User-Agent":           "Pullrol-AI-Reviewer/1.0",
  };
}

// ── Generic GitHub API fetch ──────────────────────────────────────────────────
export async function ghFetch(path, method = "GET", body = null) {
  const url  = `${GITHUB_API}${path}`;
  const opts = { method, headers: githubHeaders() };
  if (body) opts.body = JSON.stringify(body);

  let res;
  try {
    res = await fetch(url, opts);
  } catch (netErr) {
    // Network-level failure — log details and throw clear message
    console.error(`[GitHub] Network error on ${method} ${url}:`, netErr.message, netErr.cause ?? "");
    throw new Error(`GitHub network error: ${netErr.message}${netErr.cause ? " — " + netErr.cause : ""}`);
  }

  let data;
  try {
    data = await res.json();
  } catch(_) {
    data = {};
  }

  if (!res.ok) {
    const msg = data.message ?? data.error ?? `HTTP ${res.status}`;
    console.error(`[GitHub] ${res.status} on ${path}:`, JSON.stringify(data).slice(0, 400));
    const err = new Error(`GitHub API error: ${msg}`);
    err.status  = res.status;
    err.details = data;
    throw err;
  }

  return data;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET PR info — verify it exists and is open before submitting
// ─────────────────────────────────────────────────────────────────────────────
export async function getPullRequest(owner, repo, pullNumber) {
  return ghFetch(`/repos/${owner}/${repo}/pulls/${pullNumber}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// GET PR files — returns the list of changed files with their diff positions
// GitHub inline comments require a valid "position" within the diff
// ─────────────────────────────────────────────────────────────────────────────
export async function getPRFiles(owner, repo, pullNumber) {
  return ghFetch(`/repos/${owner}/${repo}/pulls/${pullNumber}/files`);
}

// ─────────────────────────────────────────────────────────────────────────────
// SUBMIT REVIEW — the core action
// event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT"
// comments: array of inline comments (optional)
// ─────────────────────────────────────────────────────────────────────────────
export async function submitReview({ owner, repo, pullNumber, event, body, comments = [] }) {
  // Validate event type
  const validEvents = ["APPROVE", "REQUEST_CHANGES", "COMMENT"];
  if (!validEvents.includes(event)) {
    throw new Error(`Invalid event "${event}". Must be: ${validEvents.join(", ")}`);
  }

  // APPROVE cannot have REQUEST_CHANGES and vice versa
  // APPROVE body is optional; REQUEST_CHANGES body is required
  if (event === "REQUEST_CHANGES" && !body?.trim()) {
    throw new Error("REQUEST_CHANGES requires a review body");
  }

  // Build the payload
  const payload = { event, body: body ?? "" };

  // Add inline comments if provided and valid
  if (comments.length > 0) {
    payload.comments = comments
      .filter(c => c.path && c.body)
      .map(c => ({
        path: c.path,
        body: c.body,
        // Use "line" (new API) — falls back to "position" (legacy)
        ...(c.line    ? { line: c.line, side: c.side ?? "RIGHT" } : {}),
        ...(c.position ? { position: c.position }                 : {}),
      }));
  }

  console.log(`[GitHub] POST /repos/${owner}/${repo}/pulls/${pullNumber}/reviews`);
  console.log(`[GitHub] event=${payload.event} body_len=${payload.body?.length ?? 0} comments=${payload.comments?.length ?? 0}`);

  return ghFetch(
    `/repos/${owner}/${repo}/pulls/${pullNumber}/reviews`,
    "POST",
    payload
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// POST A SINGLE INLINE COMMENT (alternative to review comments)
// Uses the PR review comments API for individual line comments
// ─────────────────────────────────────────────────────────────────────────────
export async function postInlineComment({ owner, repo, pullNumber, commitSha, path, line, side = "RIGHT", body }) {
  return ghFetch(
    `/repos/${owner}/${repo}/pulls/${pullNumber}/comments`,
    "POST",
    { body, path, line, side, commit_id: commitSha }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GET LATEST COMMIT SHA — required for inline comments
// ─────────────────────────────────────────────────────────────────────────────
export async function getLatestCommitSha(owner, repo, pullNumber) {
  const pr = await getPullRequest(owner, repo, pullNumber);
  return pr.head.sha;
}

// ─────────────────────────────────────────────────────────────────────────────
// RESOLVE LINE → DIFF POSITION
// GitHub's inline comment API historically required "position" (line in diff),
// but since 2022 it also accepts "line" (line in file) + "side".
// This helper returns the right format based on what the API accepts.
// ─────────────────────────────────────────────────────────────────────────────
export function buildCommentLocation(line, side = "RIGHT") {
  // New API (2022+): use line number directly — simpler and more reliable
  return { line: parseInt(line, 10), side };
}

// ── Direct post helper (used by /post-comment) ───────────────────────────────
export async function ghPost(path, body) {
  return ghFetch(path, "POST", body);
}
