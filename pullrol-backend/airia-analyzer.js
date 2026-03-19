// airia-analyzer.js — Pullrol × Airia AI Agent
// Calls Airia agent. NO silent fallback — logs exact error so you can debug.

import { buildUserPrompt as buildPrompt, getMockResponse } from "./providers/prompt.js";

// ── System prompt — paste this in your Airia agent's Instructions field ───────
export const AIRIA_SYSTEM_PROMPT = `You are Pullrol, an expert AI code reviewer integrated into GitHub.
Analyze Pull Request diffs and return ONLY valid JSON — no markdown fences, no text outside the JSON.

RULES:
- Reference exact filename and line number for every issue
- Every issue must include a concrete runnable fix
- If code is clean, say so — do not invent issues
- Return ONLY this JSON structure:

{
  "summary": {
    "overview": "<2-3 sentence description>",
    "verdict": "approve" | "request_changes" | "comment",
    "riskLevel": "low" | "medium" | "high",
    "confidence": 0.95
  },
  "issues": [
    {
      "id": "<slug>",
      "severity": "bug" | "security" | "performance" | "style",
      "file": "<filename>",
      "line": <integer or null>,
      "title": "<one-line description>",
      "description": "<why this is a problem>",
      "fix": "<corrected code>",
      "confidence": 0.9
    }
  ],
  "tests": {
    "framework": "<jest|mocha|pytest>",
    "cases": [{ "name": "<description>", "code": "<test code>" }]
  },
  "comments": [
    { "file": "<filename>", "line": <integer or null>, "body": "<GitHub comment>" }
  ]
}`;

// ── Call Airia Agent ──────────────────────────────────────────────────────────
async function callAiria(diff) {
  const apiKey   = process.env.AIRIA_API_KEY;
  const agentUrl = process.env.AIRIA_AGENT_URL;

  if (!apiKey)   throw new Error("AIRIA_API_KEY missing in .env");
  if (!agentUrl) throw new Error("AIRIA_AGENT_URL missing in .env");

  const userMessage = buildPrompt(diff);
  console.log(`[Airia] → ${agentUrl}`);
  console.log(`[Airia] Sending ${userMessage.length} chars…`);

  const controller = new AbortController();
  const timeout    = setTimeout(() => controller.abort(), 90000); // 90s

  let res;
  try {
    res = await fetch(agentUrl, {
      method:  "POST",
      signal:  controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-API-Key":    apiKey,
      },
      body: JSON.stringify({
        UserInput:      userMessage,
        AsyncExecution: false,
      }),
    });
  } catch (fetchErr) {
    clearTimeout(timeout);
    throw new Error(`Airia network error: ${fetchErr.message}`);
  }
  clearTimeout(timeout);

  console.log(`[Airia] HTTP ${res.status}`);

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Airia HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  const data = await res.json();

  // ── Log the full raw response so we can see exact field names ─────────────
  console.log("[Airia] Raw response keys:", Object.keys(data));
  console.log("[Airia] Raw response:", JSON.stringify(data).slice(0, 500));

  // Airia response field — try every known variant
  const raw =
    data.Result        ??   // documented field
    data.result        ??
    data.Output        ??
    data.output        ??
    data.response      ??
    data.Response      ??
    data.content       ??
    data.Content       ??
    data.message       ??
    data.Message       ??
    data.text          ??
    data.Text          ??
    // Sometimes Airia wraps in a messages array
    data.messages?.[0]?.content ??
    data.choices?.[0]?.message?.content ??
    "";

  if (!raw) {
    console.error("[Airia] Full response:", JSON.stringify(data, null, 2));
    throw new Error("Airia returned empty result — check the logs above for the actual field name");
  }

  // Strip markdown fences — handles ```json\n...\n``` and all variants
  let cleaned = raw.trim();
  // Remove opening fence: ```json or ``` 
  cleaned = cleaned.replace(/^```(?:json)?[\s\n]*/i, "");
  // Remove closing fence
  cleaned = cleaned.replace(/[\s\n]*```\s*$/i, "");
  cleaned = cleaned.trim();

  // Find the first { and last } to extract pure JSON even if there's surrounding text
  const jsonStart = cleaned.indexOf("{");
  const jsonEnd   = cleaned.lastIndexOf("}");
  if (jsonStart !== -1 && jsonEnd !== -1 && jsonEnd > jsonStart) {
    cleaned = cleaned.slice(jsonStart, jsonEnd + 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (parseErr) {
    console.error("[Airia] Could not parse JSON. Cleaned output:", cleaned.slice(0, 500));
    throw new Error(`Airia response is not valid JSON: ${parseErr.message}`);
  }

  parsed._meta = {
    provider:     "Airia",
    model:        data.ModelUsed ?? data.model ?? data.Model ?? "airia-agent",
    inputTokens:  data.InputTokens  ?? data.PromptTokens   ?? data.input_tokens  ?? 0,
    outputTokens: data.OutputTokens ?? data.CompletionTokens ?? data.output_tokens ?? 0,
    executionId:  data.ExecutionId  ?? data.PipelineExecutionId ?? data.id ?? null,
    analyzedAt:   new Date().toISOString(),
  };

  return parsed;
}

// ── Main export ───────────────────────────────────────────────────────────────
export async function analyzePR(diff) {
  const hasAiria = !!(process.env.AIRIA_API_KEY && process.env.AIRIA_AGENT_URL);

  if (hasAiria) {
    try {
      const result = await callAiria(diff);
      console.log(`[Airia] ✅ Done — ${result.issues?.length ?? 0} issues, provider: ${result._meta?.model}`);
      return result;
    } catch (err) {
      // Print the FULL error — no silent swallowing
      console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
      console.error("[Airia] ❌ FAILED:", err.message);
      console.error("[Airia] Check your AIRIA_API_KEY and AIRIA_AGENT_URL in .env");
      console.error("[Airia] Agent URL:", process.env.AIRIA_AGENT_URL);
      console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
      console.warn("[Airia] Falling back to local LLM");
    }
  } else {
    console.warn("[Airia] Not configured — using local LLM. Set AIRIA_API_KEY and AIRIA_AGENT_URL in .env");
  }

  // Fallback: Groq via direct API call (no local module needed)
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey) {
    try {
      console.log("[Groq] Trying Groq fallback…");
      const ctrl = new AbortController();
      const tid  = setTimeout(() => ctrl.abort(), 60000);
      const gr   = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method:  "POST",
        signal:  ctrl.signal,
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${groqKey}` },
        body: JSON.stringify({
          model:    process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",
          messages: [
            { role: "system", content: AIRIA_SYSTEM_PROMPT },
            { role: "user",   content: buildPrompt(diff) },
          ],
          temperature: 0.2,
          max_tokens:  4000,
        }),
      });
      clearTimeout(tid);
      if (!gr.ok) throw new Error(`Groq HTTP ${gr.status}`);
      const gd  = await gr.json();
      const raw = gd.choices?.[0]?.message?.content ?? "";
      const cleaned = raw.replace(/^```(?:json)?\s*/im,"").replace(/\s*```\s*$/im,"").trim();
      const parsed  = JSON.parse(cleaned);
      parsed._meta  = { provider: "Groq", model: gd.model, inputTokens: gd.usage?.prompt_tokens ?? 0, outputTokens: gd.usage?.completion_tokens ?? 0, analyzedAt: new Date().toISOString() };
      console.log(`[Groq] ✅ Done — ${parsed.issues?.length ?? 0} issues`);
      return parsed;
    } catch (err) {
      console.error("[Groq] Failed:", err.message);
    }
  }

  // Last resort: mock
  console.error("[Fallback] All providers failed — returning mock response");
  const mock = getMockResponse(diff);
  mock._meta = { provider: "Mock", model: "mock-v1", inputTokens: 0, outputTokens: 0, analyzedAt: new Date().toISOString() };
  return mock;
}
