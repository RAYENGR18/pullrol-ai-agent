// server-airia.js — Pullrol Backend v3 (Airia-powered)
import express from "express";
import cors    from "cors";
import { analyzePR } from "./airia-analyzer.js";
import { submitReview, getPullRequest, buildCommentLocation, ghPost, ghFetch } from "./github-api.js";

const app  = express();
const PORT = process.env.PORT || 3000;

// This server acts with the user's GitHub token, so only the extension, which
// runs on github.com pages, may call it from a browser. The CORS header alone
// does not stop a request from being executed, so other origins are refused.
const ALLOWED_ORIGIN = "https://github.com";
app.use((req, res, next) => {
  const { origin } = req.headers;
  if (origin && origin !== ALLOWED_ORIGIN)
    return res.status(403).json({ error: "Origin not allowed" });
  next();
});
app.use(cors({ origin: ALLOWED_ORIGIN }));
app.use(express.json({ limit: "4mb" }));

// ── Health ─────────────────────────────────────────────────────────────────────
app.get("/", (req, res) => res.json({
  status:   "ok",
  service:  "Pullrol x Airia",
  version:  "3.0.0",
  airia:    process.env.AIRIA_API_KEY ? "configured" : "missing",
  github:   process.env.GITHUB_TOKEN  ? "configured" : "missing",
}));

// ── Check token ────────────────────────────────────────────────────────────────
app.get("/check-token", async (req, res) => {
  if (!process.env.GITHUB_TOKEN)
    return res.json({ configured: false, valid: false, reason: "GITHUB_TOKEN not set" });
  try {
    const r = await fetch("https://api.github.com/user", {
      headers: { "Authorization": "Bearer " + process.env.GITHUB_TOKEN, "Accept": "application/vnd.github+json" }
    });
    if (r.ok) {
      const u = await r.json();
      return res.json({ configured: true, valid: true, login: u.login });
    }
    return res.json({ configured: true, valid: false, reason: "HTTP " + r.status });
  } catch(e) {
    return res.json({ configured: true, valid: false, reason: e.message });
  }
});

// ── Analyze ────────────────────────────────────────────────────────────────────
app.post("/analyze", async (req, res) => {
  const { diff } = req.body;
  if (!diff?.files?.length) return res.status(400).json({ error: "Missing diff" });
  try { return res.json(await analyzePR(diff)); }
  catch(err) { return res.status(500).json({ error: err.message }); }
});

// ── Parse git patch → Set of valid right-side line numbers ────────────────────
function parsePatchLines(patch) {
  const valid = new Set();
  if (!patch) return valid;
  let cur = 0;
  for (const row of patch.split("\n")) {
    const h = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { cur = parseInt(h[1], 10) - 1; continue; }
    if (row.startsWith("-")) continue;
    cur++;
    if (row.startsWith("+") || row.startsWith(" ")) valid.add(cur);
  }
  return valid;
}

function closestPatchLine(validLines, target) {
  if (!validLines.size) return null;
  return Array.from(validLines).reduce((best, cur) =>
    Math.abs(cur - target) < Math.abs(best - target) ? cur : best
  );
}

// ── Validate comments against actual PR files ─────────────────────────────────
async function validateComments(owner, repo, pull_number, comments) {
  if (!comments.length) return [];

  const prFiles = await ghFetch("/repos/" + owner + "/" + repo + "/pulls/" + pull_number + "/files");
  const filenames = prFiles.map(f => f.filename);
  console.log("[validate] PR files:", filenames.join(", "));
  console.log("[validate] AI paths:", comments.map(c => c.path).join(", "));

  const result = [];
  for (const c of comments) {
    // Skip unknown paths
    if (!c.path || c.path === "unknown" || c.path.trim() === "") {
      console.warn("[validate] Skipping unknown path");
      continue;
    }

    // Find matching PR file
    const match = prFiles.find(f =>
      f.filename === c.path ||
      f.filename.endsWith("/" + c.path.split("/").pop()) ||
      c.path.endsWith("/" + f.filename.split("/").pop()) ||
      f.filename.split("/").pop() === c.path.split("/").pop()
    );

    if (!match) {
      console.warn("[validate] No match for \"" + c.path + "\" — skipping");
      continue;
    }

    if (match.filename !== c.path)
      console.log("[validate] Path corrected: \"" + c.path + "\" → \"" + match.filename + "\"");

    // Validate line number
    const validLines = parsePatchLines(match.patch || "");
    let finalLine = c.line;

    if (!validLines.has(c.line)) {
      finalLine = closestPatchLine(validLines, c.line);
      if (!finalLine) {
        console.warn("[validate] No valid line for " + match.filename + ":" + c.line + " — skipping");
        continue;
      }
      console.log("[validate] Line adjusted " + c.line + " → " + finalLine + " in " + match.filename);
    }

    result.push({ ...c, path: match.filename, line: finalLine });
  }

  console.log("[validate] " + result.length + "/" + comments.length + " comments valid");
  return result;
}

// ── Delete pending reviews (GitHub: one pending per user) ─────────────────────
async function deletePendingReviews(owner, repo, pull_number) {
  try {
    const reviews = await ghFetch("/repos/" + owner + "/" + repo + "/pulls/" + pull_number + "/reviews");
    for (const r of reviews) {
      if (r.state === "PENDING") {
        await ghFetch("/repos/" + owner + "/" + repo + "/pulls/" + pull_number + "/reviews/" + r.id, "DELETE");
        console.log("[submit-review] Deleted pending review #" + r.id);
        await new Promise(res => setTimeout(res, 300));
      }
    }
  } catch(e) {
    console.warn("[submit-review] Could not cleanup pending reviews:", e.message);
  }
}

// ── Submit Review ──────────────────────────────────────────────────────────────
app.post("/submit-review", async (req, res) => {
  const { owner, repo, pull_number, event, body, comments = [] } = req.body;

  if (!owner || !repo || !pull_number || !event)
    return res.status(400).json({ error: "Required: owner, repo, pull_number, event" });
  if (!process.env.GITHUB_TOKEN)
    return res.status(500).json({ error: "GITHUB_TOKEN not configured" });

  let normalizedEvent = event.toUpperCase().replace(/ /g, "_");
  console.log("[/submit-review] " + owner + "/" + repo + "#" + pull_number + " → " + normalizedEvent + " (" + comments.length + " comments)");

  try {
    // Sanitize body
    const safeBody = (body || "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").slice(0, 65536);
    console.log("[/submit-review] Body length: " + safeBody.length + " chars");

    // Validate and fix comment paths/lines
    const validatedComments = await validateComments(owner, repo, pull_number, comments);

    // Delete any existing pending reviews
    await deletePendingReviews(owner, repo, pull_number);

    // Submit review
    let review;
    try {
      review = await submitReview({
        owner, repo,
        pullNumber: parseInt(pull_number),
        event: normalizedEvent,
        body: safeBody,
        comments: validatedComments,
      });
    } catch (firstErr) {
      console.error("[/submit-review] First attempt failed:", firstErr.message);
      if (firstErr.status === 422 && validatedComments.length > 0) {
        console.warn("[/submit-review] Retrying without inline comments");
        review = await submitReview({
          owner, repo,
          pullNumber: parseInt(pull_number),
          event: normalizedEvent,
          body: safeBody,
          comments: [],
        });
      } else {
        throw firstErr;
      }
    }

    console.log("[/submit-review] ✅ Review #" + review.id + " — " + review.state);
    return res.json({
      success:       true,
      reviewId:      review.id,
      state:         review.state,
      submittedAt:   review.submitted_at,
      commentsCount: validatedComments.length,
      htmlUrl:       review.html_url,
    });

  } catch(err) {
    console.error("[/submit-review] ❌", err.message);
    let msg = err.message;
    if (err.status === 401) msg = "GitHub token invalid";
    if (err.status === 403) msg = "Token lacks pull_requests:write permission";
    if (err.status === 404) msg = "PR not found";
    if (msg.includes("not accessible") || msg.includes("collaborator"))
      msg = "Must be a collaborator to submit reviews";
    return res.status(err.status || 500).json({ success: false, error: msg });
  }
});

// ── Post single inline comment ────────────────────────────────────────────────
app.post("/post-comment", async (req, res) => {
  const { owner, repo, pull_number, path, line, side = "RIGHT", body } = req.body;

  if (!owner || !repo || !pull_number || !path || !line || !body)
    return res.status(400).json({ success: false, error: "Required: owner, repo, pull_number, path, line, body" });
  if (!process.env.GITHUB_TOKEN)
    return res.status(500).json({ success: false, error: "GITHUB_TOKEN not configured" });

  const lineInt = parseInt(line, 10);
  if (!Number.isInteger(lineInt) || lineInt <= 0)
    return res.status(400).json({ success: false, error: "Invalid line: " + line });

  try {
    const pr    = await getPullRequest(owner, repo, parseInt(pull_number));
    const sha   = pr.head.sha;
    const files = await ghFetch("/repos/" + owner + "/" + repo + "/pulls/" + pull_number + "/files");

    const prFile = files.find(f =>
      f.filename === path ||
      f.filename.endsWith("/" + path.split("/").pop()) ||
      path.endsWith("/" + f.filename.split("/").pop()) ||
      f.filename.split("/").pop() === path.split("/").pop()
    );

    if (!prFile) {
      console.warn("[/post-comment] \"" + path + "\" not in PR diff");
      return res.status(422).json({ success: false, error: "File not in PR diff", canPost: false });
    }

    const validLines = parsePatchLines(prFile.patch || "");
    let finalLine = validLines.has(lineInt) ? lineInt : closestPatchLine(validLines, lineInt);

    if (!finalLine) {
      console.warn("[/post-comment] No valid line for " + prFile.filename + ":" + lineInt);
      return res.status(422).json({ success: false, error: "Line not in diff", canPost: false });
    }

    if (finalLine !== lineInt)
      console.log("[/post-comment] Line adjusted " + lineInt + " → " + finalLine);

    const comment = await ghPost(
      "/repos/" + owner + "/" + repo + "/pulls/" + pull_number + "/comments",
      { body, path: prFile.filename, line: finalLine, side, commit_id: sha }
    );

    console.log("[/post-comment] ✅ " + prFile.filename + ":" + finalLine);
    return res.json({ success: true, commentId: comment.id, htmlUrl: comment.html_url, postedLine: finalLine });

  } catch(err) {
    console.error("[/post-comment] ❌", err.message);
    return res.status(err.status || 500).json({ success: false, error: err.message, canPost: false });
  }
});

// ── Analyze + Auto-submit ──────────────────────────────────────────────────────
app.post("/analyze-and-review", async (req, res) => {
  const { diff, owner, repo, pull_number, autoSubmit = false } = req.body;
  if (!diff?.files?.length) return res.status(400).json({ error: "Missing diff" });

  try {
    const analysis = await analyzePR(diff);
    if (!autoSubmit || !owner || !repo || !pull_number)
      return res.json({ analysis, submitted: false });
    if (!process.env.GITHUB_TOKEN)
      return res.json({ analysis, submitted: false, reason: "No GITHUB_TOKEN" });

    const verdictMap = { approve: "APPROVE", request_changes: "REQUEST_CHANGES", comment: "COMMENT" };
    const event      = (analysis.issues?.length > 0) ? "REQUEST_CHANGES" : (verdictMap[analysis.summary?.verdict] || "APPROVE");
    const issues     = analysis.issues || [];
    const sev        = { bug: "🐛", security: "🔒", performance: "⚡", style: "🎨" };

    let reviewBody = "## 🤖 Pullrol AI Review\n\n" + analysis.summary.overview + "\n\n";
    reviewBody    += "**Risk:** " + analysis.summary.riskLevel + " · **Verdict:** " + event.replace("_", " ") + "\n\n";
    if (issues.length) {
      reviewBody += "### Issues Found (" + issues.length + ")\n\n";
      issues.forEach((i, n) => {
        reviewBody += (n+1) + ". " + (sev[i.severity] || "•") + " **" + i.title + "** — `" + i.file + ":" + (i.line || "?") + "`\n   " + i.description + "\n\n";
      });
    } else {
      reviewBody += "### ✅ No issues found\n\n";
    }
    reviewBody += "---\n*Auto-reviewed by Pullrol × Airia*";

    const rawComments = issues
      .filter(i => i.fix && Number.isInteger(i.line) && i.line > 0)
      .map(i => ({ path: i.file, line: i.line, side: "RIGHT", body: "**" + i.title + "**\n\n" + i.description + "\n\n**Fix:**\n```\n" + i.fix + "\n```" }));

    const validatedComments = await validateComments(owner, repo, pull_number, rawComments);
    await deletePendingReviews(owner, repo, pull_number);

    let review;
    try {
      review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event, body: reviewBody, comments: validatedComments });
    } catch(e422) {
      if (e422.status === 422 && validatedComments.length > 0) {
        review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event, body: reviewBody, comments: [] });
      } else throw e422;
    }

    console.log("[/analyze-and-review] ✅ Review #" + review.id + " (" + event + ")");
    return res.json({ analysis, submitted: true, reviewId: review.id, state: review.state, event, commentsCount: validatedComments.length, htmlUrl: review.html_url });

  } catch(err) {
    console.error("[/analyze-and-review]", err.message);
    return res.status(err.status || 500).json({ error: err.message });
  }
});

// Listen on this computer only, not on the local network.
app.listen(PORT, "127.0.0.1", () => {
  console.log("\n✅ Pullrol × Airia  →  http://localhost:" + PORT);
  console.log("   Airia   : " + (process.env.AIRIA_API_KEY ? "✅ agent configured" : "⚠️  using local LLM fallback"));
  console.log("   GitHub  : " + (process.env.GITHUB_TOKEN  ? "✅ token configured" : "❌ GITHUB_TOKEN not set"));
  console.log("   Routes  : GET /  GET /check-token");
  console.log("             POST /analyze  /submit-review  /post-comment  /analyze-and-review\n");
});
