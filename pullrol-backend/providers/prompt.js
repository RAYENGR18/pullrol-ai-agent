// providers/prompt.js
// Single source of truth for the system prompt and diff serializer.
// Shared by all providers — changing it here affects every LLM.

export const SYSTEM_PROMPT = `You are a senior software engineer performing a thorough code review.
Analyze the GitHub Pull Request diff provided and return a structured JSON review.

RULES:
- Be specific. Always reference the exact filename and line number.
- Be actionable. Every issue must include a concrete fix with corrected code.
- Be honest. If the code is clean, say so. Do not invent issues to seem thorough.
- Do not pad with filler phrases like "Great PR!" or "Overall looks good!".
- Return ONLY valid JSON matching the schema below. No markdown, no code fences, no extra text.

OUTPUT SCHEMA (return exactly this structure):
{
  "summary": {
    "overview": "<2-3 sentence plain-English description of what this PR does>",
    "verdict": "approve" | "request_changes" | "comment",
    "riskLevel": "low" | "medium" | "high"
  },
  "issues": [
    {
      "id": "<short-unique-slug>",
      "severity": "bug" | "security" | "performance" | "style",
      "file": "<filename>",
      "line": <line number as integer, or null>,
      "title": "<one-line description>",
      "description": "<why this is a problem and what the impact is>",
      "fix": "<corrected code snippet — real runnable code, not a description>"
    }
  ],
  "tests": {
    "framework": "<jest | mocha | pytest | go-test | etc — infer from the codebase>",
    "cases": [
      {
        "name": "<test description string>",
        "code": "<complete runnable test code>"
      }
    ]
  },
  "comments": [
    {
      "file": "<filename>",
      "line": <line number as integer or null>,
      "body": "<ready-to-post GitHub review comment — markdown is allowed>"
    }
  ]
}

SEVERITY GUIDE:
- bug:         Logic error, crash risk, wrong output, missing error handling
- security:    Auth bypass, injection risk, secret exposure, missing input validation
- performance: N+1 queries, blocking I/O, memory leaks, unnecessary re-computation
- style:       Naming issues, dead code, missing types, poor readability`;

// ─────────────────────────────────────────────────────────────────────────────
// DIFF SERIALIZER
// Converts structured diff JSON → compact text patch for the LLM.
// Strips context lines to reduce token cost (saves ~60% on large PRs).
// ─────────────────────────────────────────────────────────────────────────────
export function buildUserPrompt(diff) {
  const lines = [];

  lines.push(`PR Title: ${diff.pr?.title ?? "Untitled"}`);
  lines.push(`URL: ${diff.pr?.url ?? "unknown"}`);
  lines.push(`Files changed: ${diff.stats.filesChanged}  Additions: +${diff.stats.additions}  Deletions: -${diff.stats.deletions}`);
  lines.push("");

  for (const file of diff.files) {
    lines.push("─".repeat(60));
    lines.push(`FILE: ${file.filename}  [${file.changeType}]  +${file.additions} -${file.deletions}`);

    for (const hunk of file.hunks) {
      if (hunk.header) lines.push(hunk.header);

      for (const line of hunk.lines) {
        if (line.type === "context") continue; // skip — saves tokens
        const prefix  = line.type === "addition" ? "+" : "-";
        const lineNum = line.lineNumbers.right ?? line.lineNumbers.left ?? "?";
        lines.push(`${prefix} [L${lineNum}] ${line.content}`);
      }
    }

    lines.push("");
  }

  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// MOCK RESPONSE
// Rich realistic fallback — never crashes the demo, great for UI development
// ─────────────────────────────────────────────────────────────────────────────
export function getMockResponse(diff) {
  const firstFile = diff.files?.[0]?.filename ?? "src/index.js";
  const prTitle   = diff.pr?.title ?? "this PR";

  return {
    summary: {
      overview: `${prTitle} introduces changes across ${diff.stats.filesChanged} file(s), adding ${diff.stats.additions} lines and removing ${diff.stats.deletions}. The logic appears functional but has a few issues worth addressing before merging.`,
      verdict:   "request_changes",
      riskLevel: "medium",
    },
    issues: [
      {
        id:          "missing-error-handling",
        severity:    "bug",
        file:        firstFile,
        line:        12,
        title:       "Missing error handling in async function",
        description: "The async operation has no try/catch block. An unhandled promise rejection will crash the Node.js process unless a global handler is registered.",
        fix:         "try {\n  const result = await someAsyncOp();\n  return result;\n} catch (err) {\n  console.error('[error]', err.message);\n  throw err;\n}",
      },
      {
        id:          "unvalidated-user-input",
        severity:    "security",
        file:        firstFile,
        line:        5,
        title:       "User input used without validation",
        description: "Data from req.body is passed directly into the operation without sanitization, risking injection attacks or unexpected crashes on malformed input.",
        fix:         "const { value } = req.body;\nif (!value || typeof value !== 'string') {\n  return res.status(400).json({ error: 'Invalid input' });\n}",
      },
    ],
    tests: {
      framework: "jest",
      cases: [
        {
          name: "returns 400 when required input is missing",
          code: "it('returns 400 when input is missing', async () => {\n  const res = await request(app).post('/endpoint').send({});\n  expect(res.status).toBe(400);\n  expect(res.body.error).toBeDefined();\n});",
        },
        {
          name: "handles upstream async errors gracefully",
          code: "it('handles async errors gracefully', async () => {\n  jest.spyOn(service, 'run').mockRejectedValue(new Error('upstream fail'));\n  const res = await request(app).post('/endpoint').send({ value: 'test' });\n  expect(res.status).toBe(500);\n});",
        },
      ],
    },
    comments: [
      {
        file: firstFile,
        line: 12,
        body: "**Bug:** This async call isn't wrapped in a `try/catch`. An unhandled rejection will crash the server in production. Please add error handling before merging.",
      },
      {
        file: firstFile,
        line: 5,
        body: "**Security:** Input from `req.body` is used without validation. Consider `zod` or `joi` for schema validation at the route level.",
      },
    ],
  };
}
