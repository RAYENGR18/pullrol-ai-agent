// server.js — Pullrol Backend v3 (Airia-powered)
import express from "express";
import cors    from "cors";
import { analyzePR }     from "./airia-analyzer.js";
import { submitReview, getPullRequest, buildCommentLocation, ghPost, ghFetch } from "./github-api.js";

const app  = express();
const PORT = process.env.PORT || 3000;
app.use(cors());
app.use(express.json({ limit: "4mb" }));

// ── Health ─────────────────────────────────────────────────────────────────────
app.get("/", (req, res) => res.json({
  status:   "ok",
  service:  "Pullrol × Airia",
  version:  "3.0.0",
  airia:    process.env.AIRIA_API_KEY ? "✅ configured" : "❌ no key (using local LLM)",
  github:   process.env.GITHUB_TOKEN  ? "✅ configured" : "❌ no token",
  provider: process.env.PROVIDER ?? "auto",
}));

// ── Check tokens ───────────────────────────────────────────────────────────────
app.get("/check-token", async (req, res) => {
  const status = {
    airia:  { configured: !!process.env.AIRIA_API_KEY },
    github: { configured: !!process.env.GITHUB_TOKEN, valid: false },
  };
  if (process.env.GITHUB_TOKEN) {
    try {
      const r = await fetch("https://api.github.com/user", {
        headers: { "Authorization": `Bearer ${process.env.GITHUB_TOKEN}`, "Accept": "application/vnd.github+json" }
      });
      if (r.ok) { const u = await r.json(); status.github.valid = true; status.github.login = u.login; }
      else         status.github.reason = `HTTP ${r.status}`;
    } catch(e) { status.github.reason = e.message; }
  }
  res.json({ ...status.github, airia: status.airia });
});

// ── Analyze ────────────────────────────────────────────────────────────────────
app.post("/analyze", async (req, res) => {
  const { diff } = req.body;
  if (!diff?.files?.length) return res.status(400).json({ error: "Missing diff" });
  try { return res.json(await analyzePR(diff)); }
  catch(err) { console.error("[/analyze]", err.message); return res.status(500).json({ error: err.message }); }
});

// ── Submit Review ──────────────────────────────────────────────────────────────
app.post("/submit-review", async (req, res) => {
  const { owner, repo, pull_number, event, body, comments = [] } = req.body;
  if (!owner || !repo || !pull_number || !event)
    return res.status(400).json({ error: "Required: owner, repo, pull_number, event" });
  if (!process.env.GITHUB_TOKEN)
    return res.status(500).json({ error: "GITHUB_TOKEN not configured" });

  const normalizedEvent = event.toUpperCase().replace(/ /g,"_");
  console.log(`[/submit-review] ${owner}/${repo}#${pull_number} → ${normalizedEvent} (${comments.length} inline comments)`);
  try {
    // Strict filter — GitHub rejects: non-integer lines, line=0, missing path
    const inlineComments = comments
      .filter(c => {
        if (!c.path || !c.body) return false;
        const line = parseInt(c.line, 10);
        if (!Number.isInteger(line) || line <= 0) {
          console.log(`[/submit-review] Skipping comment — invalid line: ${c.line} on ${c.path}`);
          return false;
        }
        return true;
      })
      .map(c => ({ path: c.path, body: c.body, ...buildCommentLocation(parseInt(c.line, 10), c.side ?? "RIGHT") }));

    console.log(`[/submit-review] Sending ${inlineComments.length} valid inline comments (${comments.length - inlineComments.length} skipped)`);
    // Note: inline comments fail if path doesn't exactly match PR files — handled by retry

    // Try with inline comments first; if 422, retry without them
    // GitHub rule: cannot REQUEST_CHANGES on your own PR — downgrade to COMMENT
    // We detect this by checking if the PR author matches the token owner
    let finalEvent = normalizedEvent;
    if (normalizedEvent === "REQUEST_CHANGES") {
      try {
        const pr = await getPullRequest(owner, repo, parseInt(pull_number));
        const tokenUser = process.env.GITHUB_TOKEN_USER; // optional hint
        // If we know the token login, check
        if (pr.user?.login && pr.head?.repo?.owner?.login === pr.user?.login) {
          console.log(`[/submit-review] Own PR detected — downgrading REQUEST_CHANGES → COMMENT`);
          finalEvent = "COMMENT";
        }
      } catch(_) {}
    }
    normalizedEvent = finalEvent;

    // Sanitize body — remove null bytes, control chars (GitHub rejects them)
    const safeBody = (body ?? "")
      .replace(/\x00/g, "")           // null bytes
      .replace(/\r\n/g, "\n")         // normalize line endings
      .replace(/[\x01-\x08\x0B-\x0C\x0E-\x1F]/g, "") // control chars except \n and \t
      .slice(0, 65536);               // GitHub body limit

    console.log(`[/submit-review] Body length: ${safeBody.length} chars`);

    let review;
    try {
      review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event: normalizedEvent, body: safeBody, comments: inlineComments });
    } catch (firstErr) {
      console.error("[/submit-review] First attempt failed:", firstErr.message, "status:", firstErr.status);
      if (firstErr.status === 422 || firstErr.message?.includes("Unprocessable")) {
        if (inlineComments.length > 0) {
          console.warn("[/submit-review] Retrying without inline comments");
          review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event: normalizedEvent, body: safeBody, comments: [] });
          console.log("[/submit-review] ✅ Submitted without inline comments");
        } else {
          // 422 even without comments — try with minimal body
          console.warn("[/submit-review] Retrying with minimal body");
          const minimalBody = `Pullrol AI Review: ${normalizedEvent.replace("_"," ")}`;
          review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event: normalizedEvent, body: minimalBody, comments: [] });
          console.log("[/submit-review] ✅ Submitted with minimal body");
        }
      } else {
        throw firstErr;
      }
    }
    console.log(`[/submit-review] ✅ Review #${review.id}`);
    return res.json({ success: true, reviewId: review.id, state: review.state, submittedAt: review.submitted_at, commentsCount: inlineComments.length, htmlUrl: review.html_url });
  } catch(err) {
    console.error("[/submit-review]", err.message);
    let msg = err.message;
    if (err.status === 401) msg = "GitHub token invalid or expired";
    if (err.status === 403) msg = "GitHub token lacks pull_requests:write permission";
    if (err.status === 404) msg = "PR not found";
    if (msg.includes("not accessible") || msg.includes("collaborator")) msg = "You must be a collaborator to submit reviews on this repo";
    // Log full details for 422 debugging
    if (err.status === 422) {
      console.error("[/submit-review] 422 full details:", JSON.stringify(err.details, null, 2));
    }
    return res.status(err.status ?? 500).json({ success: false, error: msg, detail: err.details });
  }
});

// ── Post inline comment ────────────────────────────────────────────────────────
app.post("/post-comment", async (req, res) => {
  const { owner, repo, pull_number, path, line, side = "RIGHT", body } = req.body;

  if (!owner || !repo || !pull_number || !path || !line || !body)
    return res.status(400).json({ success: false, error: "Required: owner, repo, pull_number, path, line, body" });

  if (!process.env.GITHUB_TOKEN)
    return res.status(500).json({ success: false, error: "GITHUB_TOKEN not configured" });

  const lineInt = parseInt(line, 10);
  if (!Number.isInteger(lineInt) || lineInt <= 0)
    return res.status(400).json({ success: false, error: `Invalid line number: ${line}` });

  try {
    const pr  = await getPullRequest(owner, repo, parseInt(pull_number));
    const sha = pr.head.sha;

    // Get PR files to validate path and line
    const files  = await ghFetch(`/repos/${owner}/${repo}/pulls/${pull_number}/files`);
    const prFile = files.find(f =>
      f.filename === path ||
      f.filename.endsWith("/" + path.split("/").pop()) ||
      path.endsWith("/" + f.filename.split("/").pop())
    );

    if (!prFile) {
      console.warn(`[/post-comment] "${path}" not found in PR diff`);
      return res.status(422).json({ success: false, error: `File "${path}" not in this PR diff`, canPost: false });
    }

    // Parse patch → find valid right-side lines
    const validLines = parsePatchLines(prFile.patch ?? "");
    console.log(`[/post-comment] Valid lines in ${prFile.filename}: [${Array.from(validLines).slice(0,10).join(",")}...]`);

    // Find the exact line or closest one in the diff
    let finalLine = null;
    if (validLines.has(lineInt)) {
      finalLine = lineInt;
    } else {
      finalLine = closestLine(validLines, lineInt);
      if (finalLine) console.log(`[/post-comment] Line ${lineInt} not in diff → using closest: ${finalLine}`);
    }

    if (!finalLine) {
      console.warn(`[/post-comment] No valid line found for ${prFile.filename}:${lineInt}`);
      return res.status(422).json({ success: false, error: `Line ${lineInt} is not part of this PR's diff`, canPost: false });
    }

    // Post the inline comment directly on the line
    const comment = await ghPost(
      `/repos/${owner}/${repo}/pulls/${pull_number}/comments`,
      { body, path: prFile.filename, line: finalLine, side, commit_id: sha }
    );

    console.log(`[/post-comment] ✅ Inline comment posted on ${prFile.filename}:${finalLine}`);
    return res.json({
      success:     true,
      commentId:   comment.id,
      htmlUrl:     comment.html_url,
      postedLine:  finalLine,
      requestedLine: lineInt,
      adjusted:    finalLine !== lineInt,
    });

  } catch (err) {
    console.error("[/post-comment] ❌", err.message, err.details ?? "");
    // Return failure — extension will fall back to clipboard UI
    return res.status(err.status ?? 500).json({
      success:  false,
      error:    err.message,
      canPost:  false,
    });
  }
});

// Parse git unified diff patch → Set of valid right-side (added/context) line numbers
function parsePatchLines(patch) {
  const valid = new Set();
  if (!patch) return valid;
  let cur = 0;
  for (const row of patch.split("\n")) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { cur = parseInt(hunk[1], 10) - 1; continue; }
    if (row.startsWith("-")) continue; // deleted — no right-side line
    cur++;
    if (row.startsWith("+") || row.startsWith(" ")) valid.add(cur);
  }
  return valid;
}

// Return the line number from validLines closest to target
function closestLine(validLines, target) {
  if (!validLines.size) return null;
  return Array.from(validLines).reduce((best, cur) =>
    Math.abs(cur - target) < Math.abs(best - target) ? cur : best
  );
}



app.post("/analyze-and-review", async (req, res) => {
  const { diff, owner, repo, pull_number, autoSubmit = false } = req.body;
  if (!diff?.files?.length) return res.status(400).json({ error: "Missing diff" });

  try {
    // Step 1: Airia analysis
    console.log(`[/analyze-and-review] Analyzing ${diff.stats?.filesChanged ?? "?"} files via Airia…`);
    const analysis = await analyzePR(diff);
    const issues   = analysis.issues ?? [];

    if (!autoSubmit || !owner || !repo || !pull_number) {
      return res.json({ analysis, submitted: false });
    }
    if (!process.env.GITHUB_TOKEN) {
      return res.json({ analysis, submitted: false, reason: "No GITHUB_TOKEN" });
    }

    // Step 2: Smart verdict — auto approve if clean, request changes if issues
    const verdictMap = { approve: "APPROVE", request_changes: "REQUEST_CHANGES", comment: "COMMENT" };
    const event = issues.length > 0
      ? "REQUEST_CHANGES"
      : (verdictMap[analysis.summary?.verdict] ?? "APPROVE");

    // Step 3: Build rich Markdown review body
    const sev = { bug:"🐛", security:"🔒", performance:"⚡", style:"🎨" };
    const confidence = analysis.summary?.confidence
      ? ` · ${Math.round(analysis.summary.confidence * 100)}% confidence`
      : "";

    let body = `## 🤖 Pullrol AI Review${confidence}\n\n`;
    body    += `> Powered by **Airia AI Agent** · ${new Date().toLocaleDateString()}\n\n`;
    body    += `${analysis.summary.overview}\n\n`;
    body    += `**Risk:** ${analysis.summary.riskLevel} · **Verdict:** ${event.replace("_"," ")}\n\n`;

    if (issues.length) {
      // Group by severity
      const critical = issues.filter(i => i.severity === "bug" || i.severity === "security");
      const other    = issues.filter(i => i.severity !== "bug" && i.severity !== "security");
      if (critical.length) {
        body += `### 🚨 Critical Issues (${critical.length})\n\n`;
        critical.forEach((i,n) => {
          body += `${n+1}. ${sev[i.severity]??'•'} **${i.title}** · \`${i.file}:${i.line??'?'}\``;
          if (i.confidence) body += ` · ${Math.round(i.confidence*100)}%`;
          body += `\n   ${i.description}\n\n`;
        });
      }
      if (other.length) {
        body += `### 💡 Other Issues (${other.length})\n\n`;
        other.forEach((i,n) => {
          body += `${n+1}. ${sev[i.severity]??'•'} **${i.title}** · \`${i.file}:${i.line??'?'}\`\n   ${i.description}\n\n`;
        });
      }
    } else {
      body += `### ✅ No Issues Found\n\nCode looks clean — no bugs, security risks, or performance problems.\n\n`;
    }
    body += `---\n*Auto-reviewed by [Pullrol](https://github.com) × [Airia](https://airia.com)*`;

    // Step 4: One comment per issue with fix code
    const inlineComments = issues
      .filter(i => i.fix && Number.isInteger(i.line) && i.line > 0)
      .map(i => ({
        path: i.file,
        line: i.line,
        side: "RIGHT",
        body: [
          `**${sev[i.severity]??'•'} ${i.title}**`,
          ``,
          i.description,
          ``,
          `**Suggested fix:**`,
          "```",
          i.fix,
          "```",
          i.confidence ? `\n*Confidence: ${Math.round(i.confidence*100)}%*` : "",
        ].join("\n").trim(),
      }));

    // Step 5: Submit via GitHub API
    console.log(`[/analyze-and-review] Submitting ${event} with ${inlineComments.length} inline comments…`);
    let review;
    try {
      review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event, body, comments: inlineComments });
    } catch (e422) {
      if ((e422.status === 422 || e422.message?.includes("Unprocessable")) && inlineComments.length > 0) {
        console.warn("[/analyze-and-review] 422 — retrying without inline comments");
        review = await submitReview({ owner, repo, pullNumber: parseInt(pull_number), event, body, comments: [] });
      } else { throw e422; }
    }
    console.log(`[/analyze-and-review] ✅ Review #${review.id} (${event})`);
    return res.json({
      analysis,
      submitted:     true,
      reviewId:      review.id,
      state:         review.state,
      event,
      commentsCount: inlineComments.length,
      htmlUrl:       review.html_url,
    });

  } catch(err) {
    console.error("[/analyze-and-review]", err.message);
    return res.status(err.status ?? 500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`\n✅ Pullrol × Airia  →  http://localhost:${PORT}`);
  console.log(`   Airia   : ${process.env.AIRIA_API_KEY  ? "✅ agent configured" : "⚠️  using local LLM fallback"}`);
  console.log(`   GitHub  : ${process.env.GITHUB_TOKEN   ? "✅ token configured" : "❌ GITHUB_TOKEN not set"}`);
  console.log(`   Routes  : GET /  GET /check-token`);
  console.log(`             POST /analyze  /submit-review  /post-comment  /analyze-and-review\n`);
});
