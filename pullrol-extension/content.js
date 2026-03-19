// content.js — Pullrol Chrome Extension v2
// COMPLETE REWRITE — 4-strategy bulletproof diff extractor for GitHub 2024/2025

const BACKEND_URL        = "http://localhost:3000/analyze";
const REVIEW_URL         = "http://localhost:3000/submit-review";
const ANALYZE_REVIEW_URL = "http://localhost:3000/analyze-and-review";
const DEBUG = true;

function log(...args) {
  if (DEBUG) console.log("[Pullrol]", ...args);
}

// ═════════════════════════════════════════════════════════════════════════════
// STRATEGY 1 — Legacy unified view (.blob-code-* classes)
// Works on older GitHub UI and unified view
// ═════════════════════════════════════════════════════════════════════════════
function strategyLegacyUnified() {
  const additions = document.querySelectorAll(".blob-code-addition");
  const deletions = document.querySelectorAll(".blob-code-deletion");
  log("S1 (legacy):", { additions: additions.length, deletions: deletions.length });
  if (!additions.length && !deletions.length) return null;

  const result = makeResult();
  const containers = document.querySelectorAll("[data-tagsearch-path], .file.js-file");

  containers.forEach(container => {
    const filename = getFilename(container);
    const hunks = [];
    let hunk = null;

    container.querySelectorAll("tr").forEach(row => {
      const hunkEl = row.querySelector(".blob-code-hunk");
      if (hunkEl) {
        if (hunk) hunks.push(hunk);
        hunk = { header: hunkEl.innerText.trim(), lines: [] };
        return;
      }
      const codeEl = row.querySelector(".blob-code-addition,.blob-code-deletion,.blob-code-context");
      if (!codeEl) return;
      const type = codeEl.classList.contains("blob-code-addition") ? "addition"
                 : codeEl.classList.contains("blob-code-deletion")  ? "deletion" : "context";
      if (type === "context") return;
      if (!hunk) hunk = { header: null, lines: [] };
      const inner = codeEl.querySelector(".blob-code-inner") ?? codeEl;
      const leftEl  = row.querySelector("td.blob-num:nth-child(1)");
      const rightEl = row.querySelector("td.blob-num:nth-child(2)");
      hunk.lines.push({
        type, content: inner.innerText ?? "",
        lineNumbers: {
          left:  parseInt(leftEl?.dataset?.lineNumber  ?? leftEl?.innerText,  10) || null,
          right: parseInt(rightEl?.dataset?.lineNumber ?? rightEl?.innerText, 10) || null,
        }
      });
    });
    if (hunk?.lines.length) hunks.push(hunk);
    pushFile(result, filename, "modified", hunks);
  });
  return result.stats.additions + result.stats.deletions > 0 ? result : null;
}

// ═════════════════════════════════════════════════════════════════════════════
// STRATEGY 2 — data-code-marker attribute (new GitHub, split view)
// ═════════════════════════════════════════════════════════════════════════════
function strategyDataMarker() {
  const marked = document.querySelectorAll("td[data-code-marker]");
  log("S2 (data-marker):", marked.length, "cells");
  if (!marked.length) return null;

  const result = makeResult();
  const containers = document.querySelectorAll("[data-tagsearch-path], .file, .js-file");
  const processed = containers.length ? containers : [document];

  processed.forEach(container => {
    const filename = getFilename(container === document ? null : container);
    const hunk = { header: null, lines: [] };
    container.querySelectorAll("tr").forEach(row => {
      const codeCell = row.querySelector("td[data-code-marker]");
      if (!codeCell) return;
      const marker = codeCell.getAttribute("data-code-marker");
      if (marker !== "+" && marker !== "-") return;
      const type = marker === "+" ? "addition" : "deletion";
      const inner = codeCell.querySelector(".blob-code-inner") ?? codeCell;
      const numCells = row.querySelectorAll("td[data-line-number]");
      hunk.lines.push({
        type, content: inner.innerText ?? "",
        lineNumbers: {
          left:  parseInt(numCells[0]?.getAttribute("data-line-number"), 10) || null,
          right: parseInt(numCells[1]?.getAttribute("data-line-number"), 10) || null,
        }
      });
    });
    pushFile(result, filename, "modified", [hunk]);
  });
  return result.stats.additions + result.stats.deletions > 0 ? result : null;
}

// ═════════════════════════════════════════════════════════════════════════════
// STRATEGY 3 — Background color detection (universal, view-agnostic)
// Reads computed CSS background-color of each row — green=addition, red=deletion
// Works regardless of class names GitHub uses
// ═════════════════════════════════════════════════════════════════════════════
function strategyColorDetection() {
  log("S3 (color detection)...");
  const result = makeResult();
  let found = 0;

  document.querySelectorAll("table").forEach(table => {
    const rows = table.querySelectorAll("tr");
    if (rows.length < 2) return;

    const container = table.closest("[data-tagsearch-path],.file,.js-file") ?? table;
    const filename = getFilename(container === table ? null : container);
    const hunk = { header: null, lines: [] };

    rows.forEach(row => {
      const cells = Array.from(row.querySelectorAll("td"));
      if (!cells.length) return;

      // Find code cell: non-numeric, has text content
      const codeCell = cells.find(td => {
        const t = td.innerText?.trim();
        return t && t.length > 0 && !/^\d+$/.test(t) &&
               !td.className.includes("num") && !td.className.includes("line-number");
      }) ?? cells[cells.length - 1];

      if (!codeCell?.innerText?.trim()) return;

      const rowBg  = window.getComputedStyle(row).backgroundColor;
      const cellBg = window.getComputedStyle(codeCell).backgroundColor;
      let type = null;
      if (isGreenish(rowBg) || isGreenish(cellBg))    type = "addition";
      else if (isReddish(rowBg) || isReddish(cellBg)) type = "deletion";
      if (!type) return;

      const numCells = cells.filter(td =>
        /^\d+$/.test(td.innerText?.trim()) || td.dataset.lineNumber
      );
      hunk.lines.push({
        type, content: codeCell.innerText.replace(/^[+\-]\s?/, "").trimEnd(),
        lineNumbers: {
          left:  parseInt(numCells[0]?.dataset?.lineNumber ?? numCells[0]?.innerText, 10) || null,
          right: parseInt(numCells[1]?.dataset?.lineNumber ?? numCells[1]?.innerText, 10) || null,
        }
      });
      found++;
    });

    if (hunk.lines.length) pushFile(result, filename, "modified", [hunk]);
  });

  log("S3 found:", found, "lines");
  return result.stats.additions + result.stats.deletions > 0 ? result : null;
}

// ═════════════════════════════════════════════════════════════════════════════
// STRATEGY 4 — Raw text extraction (last resort)
// Grabs any element whose text looks like a unified diff (+/- prefixed lines)
// ═════════════════════════════════════════════════════════════════════════════
function strategyRawText() {
  log("S4 (raw text)...");
  const result = makeResult();
  const hunk = { header: null, lines: [] };
  const seen = new Set();

  document.querySelectorAll(".blob-code-inner, [class*='lineContent'], [class*='code-content'], td.blob-code").forEach(el => {
    const text = el.innerText?.trim();
    if (!text) return;
    const lines = text.split("\n");
    lines.forEach(line => {
      const key = line.slice(0, 80);
      if (seen.has(key)) return;
      seen.add(key);
      if (line.startsWith("+") && !line.startsWith("+++")) {
        hunk.lines.push({ type: "addition", content: line.slice(1).trimEnd(), lineNumbers: { left: null, right: null } });
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        hunk.lines.push({ type: "deletion", content: line.slice(1).trimEnd(), lineNumbers: { left: null, right: null } });
      }
    });
  });

  log("S4 found:", hunk.lines.length, "lines");
  if (!hunk.lines.length) return null;
  pushFile(result, "extracted-diff.txt", "modified", [hunk]);
  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// ORCHESTRATOR
// ═════════════════════════════════════════════════════════════════════════════
function runAllStrategies() {
  for (const [name, fn] of [
    ["Legacy unified",   strategyLegacyUnified],
    ["data-code-marker", strategyDataMarker   ],
    ["Color detection",  strategyColorDetection],
    ["Raw text",         strategyRawText      ],
  ]) {
    try {
      const r = fn();
      if (r && r.stats.additions + r.stats.deletions > 0) {
        log(`✅ "${name}" succeeded`, r.stats);
        return r;
      }
      log(`⬜ "${name}" found nothing`);
    } catch (e) {
      log(`❌ "${name}" threw:`, e.message);
    }
  }
  return null;
}

function getPRDiffWithRetry(maxAttempts = 5, intervalMs = 1200) {
  return new Promise(resolve => {
    let attempt = 0;
    const run = () => {
      attempt++;
      log(`Attempt ${attempt}/${maxAttempts}...`);
      const result = runAllStrategies();
      const filesFound     = result?.stats?.filesChanged ?? 0;
      const additionsFound = result?.stats?.additions    ?? 0;
      const deletionsFound = result?.stats?.deletions    ?? 0;
      // Always log debug info
      console.log("DEBUG Pullrol:", { filesFound, additionsFound, deletionsFound, attempt });
      if (result && additionsFound + deletionsFound > 0) return resolve(result);
      if (attempt >= maxAttempts) {
        log("All attempts exhausted — no diff found");
        return resolve(null);
      }
      log(`Retrying in ${intervalMs}ms...`);
      setTimeout(run, intervalMs);
    };
    run();
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// HELPERS
// ═════════════════════════════════════════════════════════════════════════════
function makeResult() {
  return {
    pr: {
      title: document.querySelector(".js-issue-title,[data-testid='issue-title'],h1.gh-header-title")?.innerText?.trim() ?? null,
      url: window.location.href,
      extractedAt: new Date().toISOString(),
    },
    stats: { filesChanged: 0, additions: 0, deletions: 0 },
    files: [],
  };
}

function getFilename(container) {
  if (!container) return "unknown";
  return (
    container.dataset?.tagsearchPath ??
    container.querySelector?.("[data-path]")?.dataset?.path ??
    container.querySelector?.("[title]")?.getAttribute("title") ??
    container.querySelector?.(".file-info a,.Link--primary")?.innerText?.trim() ??
    "unknown"
  );
}

function pushFile(result, filename, changeType, hunks) {
  const adds = hunks.reduce((s, h) => s + h.lines.filter(l => l.type === "addition").length, 0);
  const dels = hunks.reduce((s, h) => s + h.lines.filter(l => l.type === "deletion").length, 0);
  if (!adds && !dels) return;
  result.files.push({ filename, changeType, additions: adds, deletions: dels, hunks });
  result.stats.additions    += adds;
  result.stats.deletions    += dels;
  result.stats.filesChanged  = result.files.length;
}

function isGreenish(rgb) {
  if (!rgb || rgb === "rgba(0, 0, 0, 0)" || rgb === "transparent") return false;
  const m = rgb.match(/(\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return false;
  const [, r, g, b] = m.map(Number);
  return g > r * 1.1 && g > b * 1.1 && g > 150;
}

function isReddish(rgb) {
  if (!rgb || rgb === "rgba(0, 0, 0, 0)" || rgb === "transparent") return false;
  const m = rgb.match(/(\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return false;
  const [, r, g, b] = m.map(Number);
  return r > g * 1.1 && r > b * 1.1 && r > 150;
}

// ═════════════════════════════════════════════════════════════════════════════
// PANEL + RENDER
// ═════════════════════════════════════════════════════════════════════════════
function createPanel() {
  const panel = document.createElement("div");
  panel.id = "pullrol-panel";
  panel.innerHTML = `
    <div class="pr-header">
      <div class="pr-header-brand">
        <img class="pr-logo-img" src="${chrome.runtime.getURL("icons/icon48.png")}" alt="Pullrol" />
        <div class="pr-brand-text">
          <span class="pr-panel-title">Pullrol</span>
          <span class="pr-panel-sub">AI Code Reviewer</span>
        </div>
      </div>
      <button class="pr-close" id="pullrol-close" title="Close panel">✕</button>
    </div>
    <div class="pr-tabs">
      <div class="pr-tab active" data-tab="analyze">Analyze</div>
      <div class="pr-tab" data-tab="fix">Fix Code</div>
      <div class="pr-tab" data-tab="tests">Tests</div>
      <div class="pr-tab" data-tab="comments">Comments</div>
    </div>
    <div class="pr-body">
      <div class="pr-view active" id="view-analyze">
        <div class="pr-actions">
          <button class="btn-primary" id="btn-analyze">⚡ Analyze PR</button>
          <button class="btn-secondary" id="btn-fix">🔧 Fix Code</button>
          <button class="btn-secondary" id="btn-tests">🧪 Gen Tests</button>
        </div>
        <div class="pr-status">
          <span class="status-dot" id="status-dot"></span>
          <span id="status-text">Ready — click Analyze PR</span>
        </div>
        <div id="analyze-results"></div>
      </div>
      <div class="pr-view" id="view-fix"><div id="fix-results"><p class="empty-state">Run "Analyze PR" first.</p></div></div>
      <div class="pr-view" id="view-tests"><div id="tests-results"><p class="empty-state">Run "Analyze PR" first.</p></div></div>
      <div class="pr-view" id="view-comments"><div id="comments-results"><p class="empty-state">Run "Analyze PR" first.</p></div></div>
    </div>`;
  return panel;
}


// ── Extract PR metadata from GitHub URL ───────────────────────────────────────
// URL format: https://github.com/{owner}/{repo}/pull/{number}/files
function getPRMeta() {
  const m = window.location.href.match(
    /github\.com\/([^\/]+)\/([^\/]+)\/pull\/(\d+)/
  );
  if (!m) return null;
  return { owner: m[1], repo: m[2], pull_number: parseInt(m[3]) };
}

const SEV = { bug:"#ef4444", security:"#f97316", performance:"#eab308", style:"#6366f1" };

function renderLoading() {
  document.getElementById("analyze-results").innerHTML = `
    <div class="result-card loading-card">
      <div class="spinner"></div>
      <div class="loading-steps">
        <div class="lstep done">✓ PR page detected</div>
        <div class="lstep active" id="lstep-extract">⟳ Extracting diff…</div>
        <div class="lstep" id="lstep-send">· Sending to AI</div>
        <div class="lstep" id="lstep-done">· Building report</div>
      </div>
    </div>`;
}

function stepDone(doneId, nextId) {
  const d = document.getElementById(doneId);
  const n = document.getElementById(nextId);
  if (d) { d.className = "lstep done"; d.textContent = "✓ " + d.textContent.replace(/^[⟳·✓]\s*/,""); }
  if (n) { n.className = "lstep active"; n.textContent = "⟳ " + n.textContent.replace(/^[⟳·✓]\s*/,""); }
}

function renderError(msg) {
  document.getElementById("analyze-results").innerHTML = `
    <div class="result-card error-card">
      <div class="card-header">⚠️ Unable to read this PR</div>
      <p class="card-text">${msg}</p>
    </div>`;
}

// ═════════════════════════════════════════════════════════════════════════════
// PULLROL ADVANCED MODULE v3
// Features: retry scroll · issue navigation · inline suggestions ·
//           comment injection · approve/request-changes automation
// ═════════════════════════════════════════════════════════════════════════════

// ── State ─────────────────────────────────────────────────────────────────────
const State = {
  issues:        [],        // current analysis issues
  currentIdx:    0,         // issue navigator index
  userScrolled:  false,     // true once user manually scrolls
  rowCache:      new Map(), // "file:line" → DOM row
  apiReady:      false,     // true when backend has valid GitHub token
  apiLogin:      null,      // GitHub username from token
};

// Check backend + GitHub token at startup (non-blocking)
async function checkBackendToken() {
  try {
    const ctrl = new AbortController();
    const tid  = setTimeout(() => ctrl.abort(), 3000);
    const res  = await fetch("http://localhost:3000/check-token", { signal: ctrl.signal });
    clearTimeout(tid);
    const data = await res.json();
    State.apiReady = data.valid === true;
    State.apiLogin = data.login ?? null;
    log(`Backend token: ${State.apiReady ? "✅ " + State.apiLogin : "❌ " + (data.reason ?? "not valid")}`);
  } catch(e) {
    State.apiReady = false;
    log("Backend not reachable — will use DOM fallback for reviews");
  }
}

// Track manual scroll — disable auto-scroll once user takes over
window.addEventListener("scroll", () => { State.userScrolled = true; }, { passive: true, once: true });

// ─────────────────────────────────────────────────────────────────────────────
// 1. SCROLL ENGINE — retry + expand + cache
// ─────────────────────────────────────────────────────────────────────────────
function expandFileContainer(row) {
  const container = row.closest(".file,.js-file,[data-tagsearch-path]");
  if (!container) return;
  // Expand collapsed file (GitHub collapses large/unchanged files)
  const btns = container.querySelectorAll(
    ".js-file-content.d-none, [data-file-collapsed='true'], .load-diff-button, button[aria-expanded='false']"
  );
  btns.forEach(btn => {
    try { btn.click(); } catch(_) {}
  });
}

// ── Pulse style (injected once into page <head>) ──────────────────────────────
function ensurePulseStyle() {
  if (document.getElementById("pullrol-pulse-style")) return;
  const style = document.createElement("style");
  style.id = "pullrol-pulse-style";
  style.textContent = `
    @keyframes pullrol-pulse {
      0%   { outline: 3px solid rgba(239,68,68,0.9); outline-offset: 0px;  background: rgba(239,68,68,0.18); }
      40%  { outline: 3px solid rgba(239,68,68,0.6); outline-offset: 3px;  background: rgba(239,68,68,0.10); }
      100% { outline: 3px solid rgba(239,68,68,0.0); outline-offset: 6px;  background: rgba(239,68,68,0.00); }
    }
    .pullrol-highlight {
      animation: pullrol-pulse 1.8s ease-out forwards;
      position: relative; z-index: 10;
    }
    .pullrol-highlight-persist {
      outline: 2px solid rgba(239,68,68,0.45) !important;
      background: rgba(239,68,68,0.07) !important;
    }
  `;
  document.head.appendChild(style);
}

// ── Remove all Pullrol highlights from the diff ────────────────────────────────
function clearHighlights() {
  document.querySelectorAll(".pullrol-highlight, .pullrol-highlight-persist")
    .forEach(el => el.classList.remove("pullrol-highlight", "pullrol-highlight-persist"));
}

// ── Mark every issue line with a subtle persistent red outline ─────────────────
function highlightAllIssues(issues) {
  ensurePulseStyle();
  clearHighlights();
  if (!issues?.length) return;
  issues.forEach(issue => {
    const row = findDiffRowCached(issue.file, issue.line);
    if (row) row.classList.add("pullrol-highlight-persist");
  });
  log("Highlighted", issues.length, "issue rows");
}

function findDiffRowCached(filename, lineNumber) {
  if (!lineNumber) return null;
  const key = `${filename}:${lineNumber}`;
  if (State.rowCache.has(key)) {
    const cached = State.rowCache.get(key);
    // Validate cached row is still in DOM
    if (document.contains(cached)) return cached;
    State.rowCache.delete(key);
  }

  // Strategy A — data-line-number (new GitHub)
  const cells = document.querySelectorAll(
    `td[data-line-number="${lineNumber}"],[data-line-number="${lineNumber}"]`
  );
  for (const cell of cells) {
    const row = cell.closest("tr");
    if (!row) continue;
    if (filename && filename !== "unknown") {
      const cont = row.closest("[data-tagsearch-path]");
      const path = cont?.dataset?.tagsearchPath ?? "";
      if (path && !path.includes(filename.split("/").pop())) continue;
    }
    State.rowCache.set(key, row);
    return row;
  }

  // Strategy B — legacy #L42 / #R42 anchors
  for (const p of ["R","L",""]) {
    const el = document.getElementById(`${p}${lineNumber}`);
    if (el) { const row = el.closest("tr") ?? el; State.rowCache.set(key, row); return row; }
  }

  // Strategy C — scan visible num cells (bounded: only first 2000 rows)
  const allRows = Array.from(document.querySelectorAll("tr")).slice(0, 2000);
  for (const row of allRows) {
    for (const cell of row.querySelectorAll("td")) {
      if ((cell.innerText?.trim() === String(lineNumber)) &&
          (cell.className.includes("num") || cell.dataset.lineNumber)) {
        State.rowCache.set(key, row);
        return row;
      }
    }
  }

  return null;
}

// Retry-based scroll — tries up to maxAttempts with 300ms between each
// Handles lazy-loaded diffs and collapsed files
async function scrollToIssueWithRetry(filename, lineNumber, { pulse=true, persist=true, maxAttempts=5 } = {}) {
  ensurePulseStyle();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const row = findDiffRowCached(filename, lineNumber);

    if (row) {
      expandFileContainer(row);
      // Let expansion re-render before measuring
      await sleep(attempt === 1 ? 0 : 200);

      const rect    = row.getBoundingClientRect();
      const scrollY = window.scrollY + rect.top - 130;
      window.scrollTo({ top: scrollY, behavior: "smooth" });

      await sleep(350);
      if (pulse)   row.classList.add("pullrol-highlight");
      if (persist) setTimeout(() => row.classList.add("pullrol-highlight-persist"), 1800);
      log(`scrollToIssue: found on attempt ${attempt}`);
      return true;
    }

    log(`scrollToIssue: attempt ${attempt}/${maxAttempts} failed, retrying…`);
    // Scroll down slightly to trigger lazy load
    window.scrollBy({ top: 400, behavior: "smooth" });
    await sleep(300);
  }

  log(`scrollToIssue: all ${maxAttempts} attempts failed for ${filename}:${lineNumber}`);
  return false;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─────────────────────────────────────────────────────────────────────────────
// 2. JUMP BUTTON — 4 states with disable during scroll
// ─────────────────────────────────────────────────────────────────────────────
function wireJumpButton(btn) {
  btn.addEventListener("click", async () => {
    const file = btn.dataset.file;
    const line = parseInt(btn.dataset.line, 10);

    // Scrolling state
    btn.disabled = true;
    btn.textContent = "⟳ Scrolling…";
    btn.classList.add("jump-btn--loading");

    const found = await scrollToIssueWithRetry(file, line, { pulse: true, persist: true });

    btn.disabled = false;
    btn.classList.remove("jump-btn--loading");

    if (found) {
      btn.textContent = "✓ Done";
      btn.classList.add("jump-btn--done");
      setTimeout(() => {
        btn.textContent = `↳ Line ${line}`;
        btn.classList.remove("jump-btn--done");
      }, 1800);
    } else {
      btn.textContent = "↺ Retry";
      btn.classList.add("jump-btn--retry");
      setTimeout(() => {
        btn.textContent = `↳ Line ${line}`;
        btn.classList.remove("jump-btn--retry");
      }, 3000);
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. ISSUE NAVIGATOR — prev / next with counter
// ─────────────────────────────────────────────────────────────────────────────
function renderNavigator() {
  const existing = document.getElementById("pullrol-navigator");
  if (existing) existing.remove();

  const issues = State.issues.filter(i => i.line != null);
  if (issues.length < 2) return;

  const nav = document.createElement("div");
  nav.id = "pullrol-navigator";
  nav.innerHTML = `
    <button class="nav-btn" id="nav-prev" title="Previous issue">← Prev</button>
    <span class="nav-counter" id="nav-counter">1 / ${issues.length}</span>
    <button class="nav-btn" id="nav-next" title="Next issue">Next →</button>
  `;

  // Insert at top of analyze results
  const container = document.getElementById("analyze-results");
  if (container) container.insertBefore(nav, container.firstChild);

  document.getElementById("nav-prev").addEventListener("click", () => navigateIssue(-1));
  document.getElementById("nav-next").addEventListener("click", () => navigateIssue(+1));
}

async function navigateIssue(direction) {
  const issues = State.issues.filter(i => i.line != null);
  if (!issues.length) return;

  State.currentIdx = (State.currentIdx + direction + issues.length) % issues.length;
  const issue = issues[State.currentIdx];

  // Update counter
  const counter = document.getElementById("nav-counter");
  if (counter) counter.textContent = `${State.currentIdx + 1} / ${issues.length}`;

  // Highlight active issue row in panel
  document.querySelectorAll(".issue-row").forEach(r => r.classList.remove("issue-row--active"));
  const activeRow = document.querySelector(`.issue-row[data-issue-idx="${State.issues.indexOf(issue)}"]`);
  if (activeRow) {
    activeRow.classList.add("issue-row--active");
    activeRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  await scrollToIssueWithRetry(issue.file, issue.line, { pulse: true, persist: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. COMMENT INJECTION — open GitHub's inline comment box & prefill it
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// COMMENT ENGINE — robust inline + review modal fallback
// ─────────────────────────────────────────────────────────────────────────────

// ── React-friendly event dispatcher (Gemini solution) ────────────────────────
// GitHub React ignores clicks with clientX=0/clientY=0 and non-full pointer sequences
function triggerReactClick(element) {
  const rect = element.getBoundingClientRect();
  const cx = rect.left + rect.width  / 2 || 10;
  const cy = rect.top  + rect.height / 2 || 10;
  const opts = { bubbles: true, cancelable: true, view: window, buttons: 1, clientX: cx, clientY: cy };
  for (const t of ["pointerdown","mousedown","pointerup","mouseup","click"]) {
    element.dispatchEvent(new MouseEvent(t, opts));
  }
}

// ── Find gutter comment button on a diff row ──────────────────────────────────
function findGutterButton(row) {
  const selectors = [
    'button[data-testid="add-line-comment"]',
    'button[aria-label*="Add a comment"]',
    'button[aria-label*="comment" i]',
    'button.add-line-comment',
    'button.js-add-line-comment',
    'td:first-child button',
    'td.blob-num button',
  ];
  for (const target of [row, row.previousElementSibling, row.nextElementSibling]) {
    if (!target) continue;
    for (const sel of selectors) {
      const btn = target.querySelector(sel);
      if (btn) return btn;
    }
  }
  return null;
}

// ── MutationObserver textarea detection (Gemini solution) ─────────────────────
// GitHub injects a new <tr> with textarea into tbody — we observe it directly
function waitForInlineTextarea(row, timeoutMs = 5000) {
  const SELECTORS = [
    'textarea[name="comment[body]"]',
    'textarea[aria-label="Comment body"]',
    'textarea[aria-label*="comment" i]',
    '.js-comment-field',
    'textarea[placeholder*="comment" i]',
    'textarea[placeholder*="Leave a" i]',
    'textarea[placeholder*="Write" i]',
  ];
  return new Promise(resolve => {
    const container = row.closest("tbody") ?? row.closest("table") ?? document.body;
    const check = () => {
      for (const sel of SELECTORS) {
        const el = container.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
      return null;
    };
    const found = check();
    if (found) { resolve(found); return; }
    const observer = new MutationObserver(() => {
      const el = check();
      if (el) { observer.disconnect(); resolve(el); }
    });
    observer.observe(container, { childList: true, subtree: true });
    setTimeout(() => { observer.disconnect(); resolve(null); }, timeoutMs);
  });
}

// ── Fill any text input — handles textarea, input, and contenteditable ──────────
function fillTextarea(el, text) {
  if (!el) return;
  el.focus();

  // Case 1: standard <textarea> or <input> — use React native setter
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    const setter = Object.getOwnPropertyDescriptor(
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype,
      "value"
    )?.set;
    if (setter) setter.call(el, text);
    else el.value = text;
    el.dispatchEvent(new Event("input",  { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  // Case 2: contenteditable div (GitHub's new rich text editor)
  if (el.contentEditable === "true" || el.getAttribute("contenteditable") === "true") {
    // Select all existing content and replace
    el.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("delete",    false, null);
    // Insert plain text (preserves line breaks)
    text.split("\n").forEach((line, i) => {
      if (i > 0) document.execCommand("insertParagraph", false, null);
      if (line)  document.execCommand("insertText",     false, line);
    });
    el.dispatchEvent(new Event("input",  { bubbles: true }));
    return;
  }

  // Case 3: look for contenteditable child (wrapper div pattern)
  const ce = el.querySelector("[contenteditable='true'], [contenteditable]");
  if (ce) { fillTextarea(ce, text); return; }
}

// ── Find the review body field — textarea OR contenteditable ─────────────────
function findReviewBodyField() {
  // Standard textarea selectors
  for (const sel of [
    'textarea[name="pull_request_review[body]"]',
    '#review-changes-modal textarea',
    '.js-review-body',
    '[data-testid="review-body"]',
    'dialog textarea',
    '.Overlay textarea',
  ]) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }
  // GitHub new rich text editor — contenteditable inside the modal
  for (const sel of [
    'dialog [contenteditable="true"]',
    '.Overlay [contenteditable="true"]',
    '[role="dialog"] [contenteditable]',
    '.js-reviews-container [contenteditable]',
    '[contenteditable="true"]',
  ]) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }
  return null;
}

// ── Find the GitHub "Review changes" button (Gemini: scan <summary> too) ─────
function findReviewChangesButton() {
  for (const sel of [
    '#review-changes-modal-trigger',
    'button[data-testid="review-changes-button"]',
    'button.js-reviews-toggle',
    '[data-target="review-changes-modal.button"]',
    'button[aria-label*="Review changes" i]',
  ]) {
    const el = document.querySelector(sel);
    if (el) { log("Review btn found:", sel); return el; }
  }
  // GitHub sometimes uses <summary> for dropdown triggers
  for (const el of document.querySelectorAll("button, summary")) {
    const t = el.textContent.trim().toLowerCase();
    if (t === "review changes" || t === "finish your review") return el;
  }
  return null;
}

// Wait for review button to hydrate (React renders it async)
function waitForReviewButton(timeoutMs = 8000) {
  return new Promise(resolve => {
    const found = findReviewChangesButton();
    if (found) { resolve(found); return; }
    const obs = new MutationObserver(() => {
      const btn = findReviewChangesButton();
      if (btn) { obs.disconnect(); resolve(btn); }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { obs.disconnect(); resolve(findReviewChangesButton()); }, timeoutMs);
  });
}

// ── Open GitHub review modal (fallback) ───────────────────────────────────────
async function openReviewModal(commentText) {
  const reviewBtn = findReviewChangesButton();
  if (!reviewBtn) { log("openReviewModal: no review button found"); return false; }
  triggerReactClick(reviewBtn);
  await sleep(700);
  const textarea = await new Promise(resolve => {
    const sel = 'textarea[name="pull_request_review[body]"], #review-changes-modal textarea, .js-review-body';
    const check = () => { const el = document.querySelector(sel); return (el && el.offsetParent !== null) ? el : null; };
    const found = check();
    if (found) { resolve(found); return; }
    const obs = new MutationObserver(() => { const el = check(); if (el) { obs.disconnect(); resolve(el); } });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { obs.disconnect(); resolve(null); }, 3000);
  });
  if (textarea) { fillTextarea(textarea, commentText); return "modal"; }
  return false;
}

// ── showLinePointer — pulsing badge that appears ON the line number cell ────
// Positions precisely on the leftmost num cell where GitHub shows the + button
function showLinePointer(row) {
  document.getElementById("pullrol-line-pointer")?.remove();

  // Priority: find the actual gutter/num cell (leftmost with a line number)
  const numCell =
    row.querySelector("td.blob-num-addition, td.blob-num-deletion, td.blob-num") ??
    row.querySelector("td[data-line-number]") ??
    row.querySelector("td:first-child");

  if (!numCell) return;

  // Inject keyframe once
  if (!document.getElementById("pullrol-pointer-style")) {
    const s = document.createElement("style");
    s.id = "pullrol-pointer-style";
    s.textContent = `
      @keyframes pullrolPointerPulse {
        0%,100% { opacity:1; transform:scale(1); }
        50%     { opacity:0.85; transform:scale(1.06); }
      }
      #pullrol-line-pointer {
        position:fixed; z-index:99999; pointer-events:none;
        background:#4f46e5; color:#fff;
        font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
        font-size:11px; font-weight:700;
        padding:3px 8px; border-radius:4px;
        box-shadow:0 2px 12px rgba(79,70,229,0.6);
        animation:pullrolPointerPulse 0.8s ease-in-out infinite;
        white-space:nowrap; line-height:1.4;
      }
    `;
    document.head.appendChild(s);
  }

  const updatePosition = () => {
    const r = numCell.getBoundingClientRect();
    if (!r.width) return;
    pointer.style.top  = (r.top  + r.height / 2 - 11) + "px";
    pointer.style.left = (r.left + 2) + "px";
  };

  const pointer = document.createElement("div");
  pointer.id = "pullrol-line-pointer";
  pointer.textContent = "← click +";
  document.body.appendChild(pointer);
  updatePosition();

  // Re-position on scroll (panel stays fixed but page scrolls)
  const onScroll = () => updatePosition();
  window.addEventListener("scroll", onScroll, { passive: true });

  // Highlight the num cell
  const origBg      = numCell.style.background;
  const origOutline = numCell.style.outline;
  numCell.style.cssText += ";background:rgba(99,102,241,0.18)!important;outline:2px solid #6366f1!important;outline-offset:-1px!important;transition:all 0.25s;";

  const cleanup = () => {
    pointer.remove();
    window.removeEventListener("scroll", onScroll);
    numCell.style.background = origBg;
    numCell.style.outline    = origOutline;
    numCell.removeEventListener("mouseenter", cleanup);
  };

  // Remove on hover (user found the spot) or after 6s
  numCell.addEventListener("mouseenter", cleanup);
  setTimeout(cleanup, 6000);
}

// ── PULLROL COMMENT UI ───────────────────────────────────────────────────────
// Instead of fighting GitHub's isTrusted restriction, we inject our OWN
// comment editor directly into the diff — editable, copyable in 1 click.
// This is the same approach GitHub Copilot uses.
// ─────────────────────────────────────────────────────────────────────────────
function openPullrolCommentUI(filename, lineNumber, commentText) {
  // Remove any existing Pullrol comment UIs
  document.querySelectorAll(".pullrol-comment-ui").forEach(el => el.remove());

  const row = findDiffRowCached(filename, lineNumber);
  if (!row) {
    // No row found — just copy to clipboard as last resort
    navigator.clipboard.writeText(commentText).catch(() => {});
    return "clipboard";
  }

  expandFileContainer(row);
  const colCount = Math.max(row.querySelectorAll("td,th").length, 2);

  const uiRow = document.createElement("tr");
  uiRow.className = "pullrol-comment-ui";

  uiRow.innerHTML = `
    <td colspan="${colCount}" class="pullrol-comment-ui-cell">
      <div class="pullrol-comment-ui-box">

        <div class="pullrol-comment-ui-header">
          <div class="pullrol-comment-ui-header-left">
            <span class="pullrol-comment-ui-avatar">AI</span>
            <span class="pullrol-comment-ui-label">Pullrol suggestion</span>
            <span class="pullrol-comment-ui-file">${escHtml(filename.split("/").pop())}:${lineNumber}</span>
          </div>
          <button class="pullrol-comment-ui-close" title="Dismiss">✕</button>
        </div>

        <div class="pullrol-comment-ui-editor">
          <textarea class="pullrol-comment-ui-textarea" spellcheck="true"
            placeholder="Edit this comment before posting…">${escHtml(commentText)}</textarea>
        </div>

        <div class="pullrol-comment-ui-footer">
          <div class="pullrol-comment-ui-hint">
            <span class="pullrol-comment-ui-hint-icon">💡</span>
            <span class="pullrol-hint-text">① Edit if needed &nbsp;② Click Copy &nbsp;③ Hover line number &nbsp;④ Click <strong>+</strong> &nbsp;⑤ Paste</span>
          </div>
          <div class="pullrol-comment-ui-actions">
            <button class="pullrol-comment-ui-btn pullrol-comment-ui-copy">
              📋 Copy comment
            </button>
            <button class="pullrol-comment-ui-btn pullrol-comment-ui-secondary pullrol-comment-ui-dismiss">
              Dismiss
            </button>
          </div>
        </div>

      </div>
    </td>`;

  row.insertAdjacentElement("afterend", uiRow);

  // Scroll into view, focus textarea, auto-copy
  setTimeout(async () => {
    uiRow.scrollIntoView({ behavior: "smooth", block: "center" });
    const ta = uiRow.querySelector(".pullrol-comment-ui-textarea");
    ta.focus();
    ta.select(); // select all so user sees content is ready
    // Auto-copy so user's clipboard is already ready
    await navigator.clipboard.writeText(commentText).catch(() => {});
    // Show auto-copied indicator
    const copyBtn = uiRow.querySelector(".pullrol-comment-ui-copy");
    if (copyBtn) {
      copyBtn.textContent = "✓ Already copied — click + on line";
      copyBtn.style.background = "#16a34a";
      setTimeout(() => {
        copyBtn.textContent = "📋 Copy comment";
        copyBtn.style.background = "";
      }, 3000);
    }
  }, 150);

  // Highlight the source row
  row.classList.add("pullrol-highlight");
  setTimeout(() => row.classList.add("pullrol-highlight-persist"), 1800);

  // ── Copy & trigger GitHub comment ────────────────────────────────────────
  uiRow.querySelector(".pullrol-comment-ui-copy").addEventListener("click", async e => {
    const btn = e.currentTarget;
    const textarea = uiRow.querySelector(".pullrol-comment-ui-textarea");
    const text = textarea.value.trim();

    // Step 1: copy to clipboard
    await navigator.clipboard.writeText(text).catch(() => {});

    // Step 2: Comment is copied. Now guide user to GitHub's + button visually.
    btn.textContent = "✓ Copied!";
    btn.style.background = "#22c55e";

    // Show the step-by-step hint inside the UI box
    const hint = uiRow.querySelector(".pullrol-comment-ui-hint span:last-child");
    if (hint) {
      hint.innerHTML = "<strong>Comment copied!</strong> Now hover the line above ↑ and click the <strong>blue +</strong> button, then paste";
    }

    // Inject a floating arrow guide that points to the line number
    showLinePointer(row);

    setTimeout(() => {
      btn.textContent = "📋 Copy & open GitHub comment";
      btn.style.background = "";
    }, 4000);
  });

  // ── Close / Dismiss ───────────────────────────────────────────────────────
  const dismiss = () => {
    uiRow.style.opacity = "0";
    uiRow.style.transform = "translateY(-6px)";
    uiRow.style.transition = "opacity .18s, transform .18s";
    setTimeout(() => uiRow.remove(), 180);
  };
  uiRow.querySelector(".pullrol-comment-ui-close").addEventListener("click", dismiss);
  uiRow.querySelector(".pullrol-comment-ui-dismiss").addEventListener("click", dismiss);

  return "ui"; // distinct result — UI is open
}

// ── postCommentOnLine — API first, clipboard UI fallback ─────────────────────
async function postCommentOnLine(filename, lineNumber, commentText) {
  // Try GitHub API if token is ready and line number is valid
  if (State.apiReady && Number.isInteger(lineNumber) && lineNumber > 0) {
    const meta = getPRMeta();
    if (meta) {
      try {
        const ctrl = new AbortController();
        const tid  = setTimeout(() => ctrl.abort(), 10000);
        const res  = await fetch("http://localhost:3000/post-comment", {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          signal:  ctrl.signal,
          body:    JSON.stringify({
            owner:       meta.owner,
            repo:        meta.repo,
            pull_number: meta.pull_number,
            path:        filename,
            line:        lineNumber,
            side:        "RIGHT",
            body:        commentText,
          }),
        });
        clearTimeout(tid);
        const result = await res.json();

        if (result.success) {
          log("postCommentOnLine: ✅ posted inline on line", result.postedLine, result.htmlUrl);
          return "api";
        }

        // canPost: false = line not in diff or file not in PR → fall through to UI
        log("postCommentOnLine: API cannot post →", result.error, "→ opening clipboard UI");
      } catch(e) {
        log("postCommentOnLine: API error:", e.message, "→ opening clipboard UI");
      }
    }
  }

  // Fallback: Pullrol comment UI (auto-copies to clipboard, guides user to paste)
  return openPullrolCommentUI(filename, lineNumber, commentText);
}

function escHtml(s = "") {
  return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

// ─────────────────────────────────────────────────────────────────────────────
// REVIEW AUTOMATION — approve / request changes with structured summary
// ─────────────────────────────────────────────────────────────────────────────
function buildReviewSummary(data, verdict) {
  const issues = data.issues ?? [];
  const icon   = verdict === "approve" ? "✅" : "❌";
  const title  = verdict === "approve" ? "Approved" : "Changes Requested";

  let md = `## ${icon} Pullrol AI Review — ${title}\n\n`;
  md += `${data.summary.overview}\n\n`;

  if (issues.length) {
    md += `### Issues Found (${issues.length})\n\n`;
    issues.forEach((i, n) => {
      const sev = { bug:"🐛", security:"🔒", performance:"⚡", style:"🎨" }[i.severity] ?? "•";
      md += `${n + 1}. ${sev} **${i.title}** — \`${i.file}:${i.line ?? "?"}\`\n`;
      md += `   ${i.description}\n\n`;
    });
  } else {
    md += `### No Issues Found\n\nCode looks clean — no bugs, security issues, or performance problems detected.\n\n`;
  }

  md += `---\n*Review generated by [Pullrol](https://github.com) AI · ${new Date().toLocaleDateString()}*`;
  return md;
}

// ── Find the Submit review button inside the open modal ──────────────────────
// Screenshot shows: green "Submit review" button bottom-right of the modal
function findSubmitReviewButton() {
  // Strategy A: test IDs and known selectors
  for (const sel of [
    'button[data-testid="submit-review-button"]',
    '.js-submit-review-button',
    'button[type="submit"][form*="review"]',
    'form[action*="reviews"] button[type="submit"]',
  ]) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) { log("Submit via selector:", sel); return el; }
  }

  // Strategy B: text scan — screenshot shows exact text "Submit review"
  // Also matches "Submit review ⌘↵" (with keyboard shortcut appended)
  for (const btn of document.querySelectorAll("button")) {
    if (btn.offsetParent === null) continue;
    const t = btn.textContent.trim().toLowerCase();
    if (t === "submit review" || t.startsWith("submit review ")) {
      log("Submit via text:", btn.textContent.trim()); return btn;
    }
  }

  // Strategy C: green/primary button in open dialog or overlay
  for (const btn of document.querySelectorAll(
    'dialog button, [role="dialog"] button, .Overlay button, [data-overlay-container] button'
  )) {
    if (btn.offsetParent === null) continue;
    const t = btn.textContent.trim().toLowerCase();
    if (t.includes("submit")) { log("Submit via dialog:", t); return btn; }
  }

  // Strategy D: any visible button with green background (GitHub uses #2da44e)
  for (const btn of document.querySelectorAll("button")) {
    if (btn.offsetParent === null) continue;
    const bg = window.getComputedStyle(btn).backgroundColor;
    const t  = btn.textContent.trim().toLowerCase();
    if (bg.includes("45, 164") || bg.includes("26, 127") || bg.includes("31, 136")) {
      if (t.includes("submit") || t.includes("review")) {
        log("Submit via green color:", t); return btn;
      }
    }
  }

  return null;
}

// ── Highlight the Submit button — creates the "almost automatic" feeling ──────
function highlightSubmitButton() {
  // Inject glow keyframe once
  if (!document.getElementById("pullrol-submit-glow-style")) {
    const s = document.createElement("style");
    s.id = "pullrol-submit-glow-style";
    s.textContent = `
      @keyframes pullrolSubmitGlow {
        0%,100% { box-shadow: 0 0 0 0 rgba(34,197,94,0.7), 0 0 0 0 rgba(34,197,94,0.4); transform: scale(1); }
        50%     { box-shadow: 0 0 0 8px rgba(34,197,94,0.2), 0 0 0 16px rgba(34,197,94,0.05); transform: scale(1.03); }
      }
      .pullrol-submit-glow {
        animation: pullrolSubmitGlow 1s ease-in-out infinite !important;
        outline: 3px solid #22c55e !important;
        outline-offset: 3px !important;
        position: relative !important;
        z-index: 9999 !important;
      }
    `;
    document.head.appendChild(s);
  }

  const submitBtn = findSubmitReviewButton();
  if (!submitBtn) { log("highlightSubmitButton: submit btn not found"); return null; }

  submitBtn.classList.add("pullrol-submit-glow");
  submitBtn.scrollIntoView({ behavior: "smooth", block: "center" });

  // Remove glow after 10s or when clicked
  const cleanup = () => submitBtn.classList.remove("pullrol-submit-glow");
  submitBtn.addEventListener("click", cleanup, { once: true });
  setTimeout(cleanup, 10000);

  return submitBtn;
}

// ── Wait for review body field (textarea OR contenteditable) ──────────────────
function waitForReviewTextarea(timeoutMs = 3000) {
  return new Promise(resolve => {
    const found = findReviewBodyField();
    if (found) { resolve(found); return; }

    const obs = new MutationObserver(() => {
      const el = findReviewBodyField();
      if (el) { obs.disconnect(); resolve(el); }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { obs.disconnect(); resolve(findReviewBodyField()); }, timeoutMs);
  });
}

async function triggerGitHubReview(type, summaryText) {
  // ── Step 1: Find the "Review changes" button ─────────────────────────────
  const reviewBtn = await waitForReviewButton(3000);
  if (!reviewBtn) {
    log("triggerGitHubReview: Review button not found after 8s");
    return { ok: false, step: "no_review_button" };
  }

  // ── Step 2: Scroll to it and open the modal ───────────────────────────────
  reviewBtn.scrollIntoView({ behavior: "smooth", block: "center" });
  await sleep(400);
  triggerReactClick(reviewBtn);
  await sleep(800);

  // ── Step 3: Fill the review body (textarea OR contenteditable) ───────────────
  const textarea = await waitForReviewTextarea(3000);
  if (textarea) {
    fillTextarea(textarea, summaryText);
    log("triggerGitHubReview: body filled ✅", textarea.tagName, textarea.contentEditable);
  } else {
    // Last resort: try finding contenteditable directly
    const ce = document.querySelector("[contenteditable='true']");
    if (ce && ce.offsetParent !== null) {
      fillTextarea(ce, summaryText);
      log("triggerGitHubReview: filled contenteditable fallback ✅");
    } else {
      log("triggerGitHubReview: body field not found — modal may not have opened");
    }
  }

  await sleep(400);

  // ── Step 4: Select the correct radio button ───────────────────────────────
  // Strategy A — by value attribute (most reliable)
  // Strategy B — by label text scan (works with React module CSS classes)
  // Strategy C — by aria/id patterns seen in GitHub DOM inspection

  const targetText = type === "approve" ? "approve" : type === "request_changes" ? "request changes" : "comment";

  let radioSelected = false;

  // A: standard value selectors
  const valueSelectors = {
    approve:         ['input[value="approve"]', 'input[value="APPROVE"]'],
    request_changes: ['input[value="request_changes"]', 'input[value="REQUEST_CHANGES"]'],
    comment:         ['input[value="comment"]', 'input[value="COMMENT"]'],
  };
  for (const sel of (valueSelectors[type] ?? [])) {
    const radio = document.querySelector(sel);
    if (radio) {
      triggerReactClick(radio);
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      log(`Radio selected via value: ${sel} ✅`);
      radioSelected = true;
      break;
    }
  }

  // B: click the LABEL whose text matches — works with React hashed class names
  // (GitHub DevTools shows: label > span.text-bold "Request changes")
  if (!radioSelected) {
    const labels = document.querySelectorAll(
      "#review-changes-modal label, .ReviewMenu label, form[action*='review'] label, label"
    );
    for (const label of labels) {
      const labelText = label.textContent.trim().toLowerCase();
      if (labelText.includes(targetText)) {
        triggerReactClick(label);
        label.click();
        log(`Radio selected via label text: "${labelText}" ✅`);
        radioSelected = true;
        break;
      }
    }
  }

  // C: find radio by sibling span text — handles hashed class names like ReviewMenu-module__RadioText_qkLyB
  if (!radioSelected) {
    const spans = document.querySelectorAll("span.text-bold, [class*='RadioText'], [class*='radio'] span");
    for (const span of spans) {
      if (span.textContent.trim().toLowerCase().includes(targetText)) {
        // The radio input is a sibling or parent's first child
        const parent = span.closest("label") ?? span.parentElement;
        const radio  = parent?.querySelector("input[type='radio']") ??
                       parent?.previousElementSibling;
        if (radio) {
          triggerReactClick(radio);
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
          log(`Radio selected via span text scan ✅`);
          radioSelected = true;
        } else {
          triggerReactClick(parent);
          parent?.click();
          log(`Radio parent clicked via span text scan ✅`);
          radioSelected = true;
        }
        break;
      }
    }
  }

  if (!radioSelected) log(`triggerGitHubReview: could not select radio for "${type}" — modal is open`);

  await sleep(500); // wait for React to re-render modal after radio click

  // ── Step 5: Find and highlight the Submit button ──────────────────────────
  // This creates the "everything is ready, just click" feeling
  const submitBtn = highlightSubmitButton();
  log(`triggerGitHubReview: submit button ${submitBtn ? "highlighted ✅" : "not found"}`);

  return { ok: true, hasSubmitBtn: !!submitBtn, hasTextarea: !!textarea };
}

// ─────────────────────────────────────────────────────────────────────────────
// INLINE SUGGESTIONS — Copilot-style boxes injected directly into diff
// ─────────────────────────────────────────────────────────────────────────────
function injectInlineSuggestions(issues) {
  document.querySelectorAll(".pullrol-suggestion").forEach(el => el.remove());
  if (!issues?.length) return;
  let injected = 0;

  issues.forEach(issue => {
    if (!issue.line || !issue.fix) return;
    const row = findDiffRowCached(issue.file, issue.line);
    if (!row) return;
    if (row.nextElementSibling?.classList?.contains("pullrol-suggestion")) return;

    const colCount = Math.max(row.querySelectorAll("td,th").length, 2);
    const sevIcon  = { bug:"🐛", security:"🔒", performance:"⚡", style:"🎨" }[issue.severity] ?? "•";
    const sevColor = { bug:"#ef4444", security:"#f97316", performance:"#eab308", style:"#6366f1" }[issue.severity] ?? "#888";
    const commentMd = `**${issue.title}**

${issue.description}

**Suggested fix:**
\`\`\`
${issue.fix}
\`\`\``;

    const tr = document.createElement("tr");
    tr.className = "pullrol-suggestion";
    tr.dataset.file = issue.file;
    tr.dataset.line = issue.line;

    tr.innerHTML = `
      <td colspan="${colCount}" class="pullrol-suggestion-cell">
        <div class="pullrol-suggestion-box">

          <div class="pullrol-sug-header">
            <div class="pullrol-sug-header-left">
              <span class="pullrol-sug-dot" style="background:${sevColor}"></span>
              <span class="pullrol-sug-badge" style="color:${sevColor};background:${sevColor}18;border-color:${sevColor}30">
                ${sevIcon} ${issue.severity}
              </span>
              <span class="pullrol-sug-title">${esc(issue.title)}</span>
            </div>
            <button class="pullrol-sug-close" title="Dismiss">✕</button>
          </div>

          <div class="pullrol-sug-body">
            <p class="pullrol-sug-desc">${esc(issue.description)}</p>
            <div class="pullrol-sug-code-block">
              <div class="pullrol-sug-code-header">
                <span class="pullrol-sug-code-lang">Suggested fix</span>
                <span class="pullrol-sug-code-file">${esc(issue.file.split("/").pop())}:${issue.line}</span>
              </div>
              <pre class="pullrol-sug-code">${esc(issue.fix)}</pre>
            </div>
          </div>

          <div class="pullrol-sug-footer">
            <div class="pullrol-sug-actions-left">
              <button class="pullrol-sug-btn pullrol-sug-open"
                data-file="${escA(issue.file)}" data-line="${issue.line}"
                data-comment="${escA(commentMd)}">
                💬 Open comment box
              </button>
              <button class="pullrol-sug-btn pullrol-sug-copy-comment"
                data-comment="${escA(commentMd)}">
                📋 Copy comment
              </button>
            </div>
            <button class="pullrol-sug-btn pullrol-sug-copy-fix"
              data-code="${escA(issue.fix)}">
              Copy fix
            </button>
          </div>

        </div>
      </td>`;

    row.insertAdjacentElement("afterend", tr);
    injected++;

    // ── Close ─────────────────────────────────────────────────────────────
    tr.querySelector(".pullrol-sug-close").addEventListener("click", () => {
      tr.style.opacity = "0"; tr.style.transform = "translateY(-4px)";
      tr.style.transition = "opacity .15s, transform .15s";
      setTimeout(() => tr.remove(), 150);
    });

    // ── Copy fix ───────────────────────────────────────────────────────────
    tr.querySelector(".pullrol-sug-copy-fix").addEventListener("click", async e => {
      const btn = e.currentTarget;
      await navigator.clipboard.writeText(btn.dataset.code).catch(() => {});
      const orig = btn.textContent;
      btn.textContent = "✓ Copied!"; btn.style.color = "#22c55e";
      setTimeout(() => { btn.textContent = orig; btn.style.color = ""; }, 1500);
    });

    // ── Copy comment ───────────────────────────────────────────────────────
    tr.querySelector(".pullrol-sug-copy-comment").addEventListener("click", async e => {
      const btn = e.currentTarget;
      await navigator.clipboard.writeText(btn.dataset.comment).catch(() => {});
      btn.textContent = "✓ Copied!";
      showToast("📋 Comment copied — hover the line number and click the <strong>+</strong> button to paste", "info", 6000);
      setTimeout(() => { btn.innerHTML = "📋 Copy comment"; }, 1800);
    });

    // ── Open comment box ───────────────────────────────────────────────────
    tr.querySelector(".pullrol-sug-open").addEventListener("click", async e => {
      const btn = e.currentTarget;
      const orig = btn.innerHTML;
      btn.textContent = "⟳ Opening…"; btn.disabled = true;

      const result = await postCommentOnLine(
        btn.dataset.file,
        parseInt(btn.dataset.line, 10),
        btn.dataset.comment
      );

      btn.disabled = false;
      handleCommentResult(btn, result, orig);
    });
  });

  log(`Injected ${injected} inline suggestions`);
}

// ─────────────────────────────────────────────────────────────────────────────
// handleCommentResult — shared feedback logic for both inline + panel buttons
// ─────────────────────────────────────────────────────────────────────────────
function handleCommentResult(btn, result, origHTML) {
  const RESET_MS = 2000;
  if (result === "api") {
    // ✅ Comment posted directly via GitHub API — no user action needed
    btn.textContent = "✓ Comment posted!";
    btn.classList.add("sug-btn--success");
    showToast("✅ Comment posted directly on GitHub!", "success", 5000);
    setTimeout(() => {
      btn.innerHTML = origHTML;
      btn.classList.remove("sug-btn--success");
    }, RESET_MS);
  } else if (result === "ui") {
    // Pullrol Comment UI is now open in the diff
    btn.textContent = "✓ Comment editor opened ↓";
    btn.classList.add("sug-btn--success");
    setTimeout(() => {
      btn.innerHTML = origHTML;
      btn.classList.remove("sug-btn--success");
    }, RESET_MS);
  } else if (result === "inline") {
    btn.textContent = "✓ GitHub box opened ↓";
    btn.classList.add("sug-btn--success");
    setTimeout(() => { btn.innerHTML = origHTML; btn.classList.remove("sug-btn--success"); }, RESET_MS);
  } else if (result === "modal") {
    btn.textContent = "✓ Review modal opened";
    btn.classList.add("sug-btn--success");
    showToast("✅ Review modal opened — select type and submit", "success", 5000);
    setTimeout(() => { btn.innerHTML = origHTML; btn.classList.remove("sug-btn--success"); }, RESET_MS);
  } else if (result === "clipboard") {
    btn.textContent = "✓ Copied — paste below";
    btn.classList.add("sug-btn--info");
    showToast("📋 Copied — click the + button on the highlighted line then paste", "info", 6000);
    setTimeout(() => { btn.innerHTML = origHTML; btn.classList.remove("sug-btn--info"); }, RESET_MS);
  } else {
    btn.textContent = "⚠ Try manually";
    btn.classList.add("sug-btn--warn");
    setTimeout(() => { btn.innerHTML = origHTML; btn.classList.remove("sug-btn--warn"); }, 3000);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REVIEW BAR — scroll-to guide + copy summary (no fragile automation)
// ─────────────────────────────────────────────────────────────────────────────
function renderReviewBar(data) {
  document.getElementById("pullrol-review-bar")?.remove();

  const issueCount = data.issues?.length ?? 0;
  const verdict    = data.summary?.verdict ?? "comment";
  const suggested  = verdict === "approve" ? "approve" : "request_changes";

  const bar = document.createElement("div");
  bar.id = "pullrol-review-bar";
  bar.innerHTML = `
    <div class="review-bar-header">
      <span class="review-bar-icon">🔍</span>
      <div class="review-bar-header-text">
        <span class="review-bar-title">Submit Review</span>
        <span class="review-bar-hint" id="review-api-hint">Checking backend…</span>
      </div>
    </div>
    <div class="review-bar-btns">
      <button class="review-btn review-btn--approve" id="btn-approve"
        title="Opens GitHub review modal · fills AI summary · selects Approve · highlights Submit">
        <span class="review-btn-icon">✅</span>
        <span class="review-btn-text">
          <strong>Approve PR</strong>
          <small>Ready to submit · ${issueCount === 0 ? "no issues" : issueCount + " minor note(s)"}</small>
        </span>
      </button>
      <button class="review-btn review-btn--reject" id="btn-reject"
        title="Opens GitHub review modal · fills AI summary · selects Request Changes · highlights Submit">
        <span class="review-btn-icon">🔄</span>
        <span class="review-btn-text">
          <strong>Request Changes</strong>
          <small>Ready to submit · ${issueCount} issue(s) to fix</small>
        </span>
      </button>
    </div>
    <div class="review-bar-note">
      Opens modal · fills AI summary · selects type · highlights Submit button
    </div>
  `;

  const analyzeView = document.getElementById("view-analyze");
  const actionsEl   = analyzeView?.querySelector(".pr-actions");
  if (actionsEl) actionsEl.insertAdjacentElement("afterend", bar);
  else if (analyzeView) analyzeView.prepend(bar);

  async function handleReview(btn, type) {
    const meta      = getPRMeta();
    const typeLabel = type === "approve" ? "Approve" : "Request changes";
    const ghEvent   = type === "approve" ? "APPROVE" : "REQUEST_CHANGES";

    btn.disabled = true;
    const originalHTML = btn.innerHTML;

    const resetBtn = (cls) => {
      setTimeout(() => {
        btn.disabled = false;
        btn.innerHTML = originalHTML;
        btn.classList.remove("review-btn--success","review-btn--info","review-btn--warn");
      }, 5000);
    };

    // ── Path A: GitHub API via backend ────────────────────────────────────
    // Only try if: meta found AND token was verified at startup
    if (meta && State.apiReady) {
      btn.innerHTML = `<span class="review-btn-icon">⟳</span>
        <span class="review-btn-text"><strong>Submitting via API…</strong><small>GitHub API</small></span>`;

      try {
        const summary = buildReviewSummary(data, type);
        const issues  = data.issues ?? [];

        // Only include comments with REAL numeric line numbers (not "unknown")
        const comments = issues
          .filter(i => i.file && i.fix && Number.isInteger(i.line) && i.line > 0)
          .map(i => ({
            path: i.file,
            line: i.line,
            side: "RIGHT",
            body: `**${i.title}**

${i.description}

**Suggested fix:**
\`\`\`
${i.fix}
\`\`\``,
          }));

        // 8 second timeout — prevents hanging forever
        const controller = new AbortController();
        const timeoutId  = setTimeout(() => controller.abort(), 8000);

        const res = await fetch(REVIEW_URL, {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          signal:  controller.signal,
          body:    JSON.stringify({
            owner:       meta.owner,
            repo:        meta.repo,
            pull_number: meta.pull_number,
            event:       ghEvent,
            body:        summary,
            comments,
          }),
        });
        clearTimeout(timeoutId);

        const result = await res.json();

        if (result.success) {
          // ✅ DONE — review submitted automatically via GitHub API
          btn.disabled = false;
          btn.innerHTML = `<span class="review-btn-icon">✅</span>
            <span class="review-btn-text">
              <strong>Review submitted!</strong>
              <small>${comments.length} comment${comments.length!==1?"s":""} · ${typeLabel}</small>
            </span>`;
          btn.classList.add("review-btn--success");
          showToast(
            `✅ <strong>Review submitted automatically!</strong><br>` +
            `${typeLabel} · ${comments.length} inline comment${comments.length!==1?"s":""} posted directly on GitHub<br>` +
            `<a href="${result.htmlUrl}" target="_blank" style="color:inherit;text-decoration:underline">View review on GitHub →</a>`,
            "success", 10000
          );
          resetBtn();
          return;
        }

        // API failed — show error, do NOT retry
        btn.disabled = false;
        const errMsg = result.error ?? "Unknown error";
        log("[handleReview] API error:", errMsg);

        // "Not accessible" = not a collaborator on this repo
        // This is a permanent error — skip DOM fallback, show clear message
        if (errMsg.includes("not accessible") || errMsg.includes("collaborator") || errMsg.includes("Resource not accessible")) {
          btn.innerHTML = `<span class="review-btn-icon">⚠</span>
            <span class="review-btn-text">
              <strong>Not a collaborator</strong>
              <small>Can only review repos you own</small>
            </span>`;
          btn.classList.add("review-btn--warn");
          showToast(
            "⚠ <strong>GitHub restriction:</strong> You can only submit reviews on repos where you are a collaborator.<br>" +
            "This works on <strong>your own repos</strong> or repos where you have write access.",
            "warn", 10000
          );
          setTimeout(() => {
            btn.innerHTML = originalHTML;
            btn.classList.remove("review-btn--warn");
          }, 6000);
          return; // ← STOP — don't fall through to DOM or retry
        }

        // Token not configured → go straight to DOM, skip error display
        if (errMsg.includes("GITHUB_TOKEN") || errMsg.includes("not configured")) {
          log("Token not configured — using DOM fallback");
        } else {
          // Other real API error — show briefly then try DOM
          btn.innerHTML = `<span class="review-btn-icon">⚠</span>
            <span class="review-btn-text"><strong>${errMsg.slice(0,50)}</strong><small>Trying GitHub UI…</small></span>`;
          await sleep(1500);
        }

      } catch (err) {
        btn.disabled = false;
        if (err.name === "AbortError") {
          log("[handleReview] API timeout — backend unreachable, using DOM fallback");
        } else {
          log("[handleReview] fetch error:", err.message, "— using DOM fallback");
        }
      }
    }

    // ── Path B: DOM — open modal, fill it, highlight Submit ───────────────
    btn.disabled = true;
    btn.innerHTML = `<span class="review-btn-icon">⟳</span>
      <span class="review-btn-text"><strong>Opening review modal…</strong><small>Preparing</small></span>`;

    const summary = buildReviewSummary(data, type);
    const domResult = await triggerGitHubReview(type, summary);

    btn.disabled = false;

    if (domResult?.ok && domResult?.hasSubmitBtn) {
      btn.innerHTML = `<span class="review-btn-icon">✅</span>
        <span class="review-btn-text"><strong>Ready — click Submit ↓</strong><small>Submit button is glowing</small></span>`;
      btn.classList.add("review-btn--success");
      showToast("✅ Review ready · click the <strong>glowing Submit review</strong> button to finish", "success", 7000);
    } else if (domResult?.ok) {
      btn.innerHTML = `<span class="review-btn-icon">✓</span>
        <span class="review-btn-text"><strong>Modal opened!</strong><small>Select type · click Submit</small></span>`;
      btn.classList.add("review-btn--success");
      showToast("✅ Review modal opened with AI summary — select type and click Submit", "success", 6000);
    } else {
      // Last resort — copy to clipboard
      try { await navigator.clipboard.writeText(summary); } catch(e) {}
      window.scrollTo({ top: 0, behavior: "smooth" });
      btn.innerHTML = `<span class="review-btn-icon">📋</span>
        <span class="review-btn-text"><strong>Summary copied!</strong><small>Click "Review changes" above</small></span>`;
      btn.classList.add("review-btn--info");
      showToast("📋 AI summary copied · click <strong>Review changes</strong> at the top and paste", "info", 8000);
    }

    resetBtn();
  }

  document.getElementById("btn-approve").addEventListener("click", e => handleReview(e.currentTarget, "approve"));
  document.getElementById("btn-reject").addEventListener("click",  e => handleReview(e.currentTarget, "request_changes"));
}


function renderAnalyze(data) {
  const { summary, issues } = data;
  State.issues     = issues ?? [];
  State.currentIdx = 0;
  State.rowCache.clear();

  const vC = { approve:"#22c55e", request_changes:"#ef4444", comment:"#f59e0b" };
  const rC = { low:"#22c55e", medium:"#f59e0b", high:"#ef4444" };
  const sevBg = { bug:"#fef2f2", security:"#fff7ed", performance:"#fefce8", style:"#f5f3ff" };

  // ── Summary card ─────────────────────────────────────────────────────────
  let html = `
    <div class="result-card summary-card">
      <div class="summary-verdict" style="border-left:3px solid ${vC[summary.verdict]??'#888'}">
        <div class="summary-overview">${summary.overview}</div>
        <div class="summary-badges">
          <span class="verdict-badge" style="background:${vC[summary.verdict]}20;color:${vC[summary.verdict]};border-color:${vC[summary.verdict]}40">
            ${summary.verdict === "approve" ? "✅" : summary.verdict === "request_changes" ? "❌" : "💬"}
            ${summary.verdict.replace(/_/g," ")}
          </span>
          <span class="verdict-badge" style="background:${rC[summary.riskLevel]}20;color:${rC[summary.riskLevel]};border-color:${rC[summary.riskLevel]}40">
            ${summary.riskLevel} risk
          </span>
          <span class="verdict-badge meta-badge">
            ${data._meta?.provider} · ${data._meta?.model?.split("-").slice(0,3).join("-")}
          </span>
        </div>
      </div>
    </div>`;

  // ── Issues ────────────────────────────────────────────────────────────────
  if (issues?.length) {
    html += `<div class="result-card issues-card">
      <div class="card-section-header">
        <span class="card-section-icon">🐛</span>
        <span class="card-section-title">Issues</span>
        <span class="issues-count-badge">${issues.length}</span>
      </div>`;

    issues.forEach((issue, idx) => {
      const sc = SEV[issue.severity] ?? "#888";
      html += `
        <div class="issue-row" data-issue-idx="${idx}" style="border-left:3px solid ${sc}20">
          <div class="issue-top">
            <span class="issue-sev-pill" style="background:${sevBg[issue.severity]??'#f8fafc'};color:${sc};border-color:${sc}30">
              ${issue.severity}
            </span>
            <span class="issue-loc">${issue.file.split("/").pop()}:${issue.line ?? "?"}</span>
          </div>
          <div class="issue-title-main">${issue.title}</div>
          <div class="issue-desc">${issue.description}</div>
          <div class="issue-action-row">
            ${issue.line != null ? `
              <button class="action-pill jump-btn"
                data-file="${escA(issue.file)}" data-line="${issue.line}">
                ↳ Line ${issue.line}
              </button>` : ""}
            ${issue.line != null && issue.fix ? `
              <button class="action-pill open-comment-btn"
                data-file="${escA(issue.file)}"
                data-line="${issue.line}"
                data-comment="${escA("**" + issue.title + "**\n\n" + issue.description + "\n\n**Fix:**\n\`\`\`\n" + issue.fix + "\n\`\`\`")}">
                💬 Open comment
              </button>
              <button class="action-pill copy-comment-btn"
                data-comment="${escA("**" + issue.title + "**\n\n" + issue.description + "\n\n**Fix:**\n\`\`\`\n" + issue.fix + "\n\`\`\`")}">
                📋 Copy
              </button>` : ""}
          </div>
        </div>`;
    });
    html += `</div>`;
  } else {
    html += `<div class="result-card"><div class="no-issues-state">✅ No issues found — clean PR!</div></div>`;
  }

  document.getElementById("analyze-results").innerHTML = html;

  // Wire jump buttons
  document.querySelectorAll(".jump-btn").forEach(wireJumpButton);

  // Wire "Open comment box" buttons
  document.querySelectorAll(".open-comment-btn").forEach(btn => {
    btn.addEventListener("click", async e => {
      const b = e.currentTarget;
      const orig = b.innerHTML;
      b.textContent = "⟳ Opening…"; b.disabled = true;
      const result = await postCommentOnLine(
        b.dataset.file, parseInt(b.dataset.line, 10), b.dataset.comment
      );
      b.disabled = false;
      handleCommentResult(b, result, orig);
    });
  });

  // Wire "Copy comment" buttons
  document.querySelectorAll(".copy-comment-btn").forEach(btn => {
    btn.addEventListener("click", async e => {
      const b = e.currentTarget;
      await navigator.clipboard.writeText(b.dataset.comment).catch(() => {});
      b.textContent = "✓ Copied!"; b.style.color = "#22c55e";
      showToast("📋 Comment copied — hover the line number and click <strong>+</strong> to paste", "info", 6000);
      setTimeout(() => { b.textContent = "📋 Copy"; b.style.color = ""; }, 1800);
    });
  });

  // Navigator + review bar
  renderNavigator();
  renderReviewBar(data);
}

// ─────────────────────────────────────────────────────────────────────────────
// runAnalysis — final version
// ─────────────────────────────────────────────────────────────────────────────
async function runAnalysis() {
  State.userScrolled = false;
  setStatus("Extracting diff…", true);
  renderLoading();

  const diff = await getPRDiffWithRetry(5, 1200);
  if (!diff || diff.stats.additions + diff.stats.deletions === 0) {
    setStatus("Could not read diff");
    renderError(
      "Unable to read this PR. Try:<br>" +
      "① Switch to <strong>Unified view</strong><br>" +
      "② Expand all collapsed files<br>" +
      "③ Refresh and try again"
    );
    return;
  }

  stepDone("lstep-extract", "lstep-send");
  setStatus(`Sending ${diff.stats.filesChanged} file(s) to AI…`, true);

  try {
    const res = await fetch(BACKEND_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diff }),
    });
    if (!res.ok) throw new Error(
      (await res.json().catch(() => ({ error: res.statusText }))).error ?? `HTTP ${res.status}`
    );

    const data = await res.json();
    stepDone("lstep-send", "lstep-done");
    await sleep(350);

    renderAnalyze(data);
    renderFix(data.issues);
    renderTests(data.tests);
    renderComments(data.comments);

    const n = data.issues?.length ?? 0;
    setStatus(`Done — ${n} issue${n !== 1 ? "s" : ""} · ${data._meta?.provider}`);

    // Highlight all issue lines on the diff
    highlightAllIssues(data.issues);

    // Inject inline suggestions (slight delay so highlights render first)
    setTimeout(() => injectInlineSuggestions(data.issues), 500);

    // Auto-scroll only if user hasn't scrolled manually
    const first = data.issues?.find(i => i.line != null);
    if (first && !State.userScrolled) {
      setTimeout(() => scrollToIssueWithRetry(first.file, first.line, { pulse: true, persist: true }), 800);
    }

  } catch (err) {
    setStatus("Analysis failed");
    renderError(`Backend error: <strong>${err.message}</strong>`);
    log("Fetch error:", err);
  }
}


// ─────────────────────────────────────────────────────────────────────────────
// TOAST — visible notification inside the Pullrol panel
// type: "success" | "info" | "warn"
// ─────────────────────────────────────────────────────────────────────────────
function showToast(message, type = "info", durationMs = 4000) {
  // Remove any existing toast first
  document.getElementById("pullrol-toast")?.remove();

  const colors = {
    success: { bg: "#f0fdf4", border: "#86efac", text: "#166534", icon: "✅" },
    info:    { bg: "#eff6ff", border: "#93c5fd", text: "#1e40af", icon: "📋" },
    warn:    { bg: "#fff7ed", border: "#fdba74", text: "#9a3412", icon: "⚠️"  },
  };
  const c = colors[type] ?? colors.info;

  const toast = document.createElement("div");
  toast.id = "pullrol-toast";
  toast.innerHTML = `
    <span class="toast-icon">${c.icon}</span>
    <span class="toast-msg">${message}</span>
    <button class="toast-close">✕</button>
  `;

  // Inline styles so the toast works even before panel.css is fully parsed
  Object.assign(toast.style, {
    position:     "fixed",
    bottom:       "20px",
    right:        "400px",       // sits just left of the panel
    zIndex:       "10000",
    display:      "flex",
    alignItems:   "flex-start",
    gap:          "8px",
    maxWidth:     "320px",
    padding:      "10px 12px",
    background:   c.bg,
    border:       `1.5px solid ${c.border}`,
    borderRadius: "10px",
    color:        c.text,
    fontSize:     "12px",
    lineHeight:   "1.5",
    fontFamily:   "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    boxShadow:    "0 4px 16px rgba(0,0,0,0.12)",
    animation:    "pullrolToastIn 0.2s ease",
  });

  // Inject keyframe once
  if (!document.getElementById("pullrol-toast-style")) {
    const s = document.createElement("style");
    s.id = "pullrol-toast-style";
    s.textContent = `
      @keyframes pullrolToastIn  { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:translateY(0); } }
      @keyframes pullrolToastOut { from { opacity:1; transform:translateY(0); }  to { opacity:0; transform:translateY(8px); } }
      #pullrol-toast .toast-icon { font-size:14px; flex-shrink:0; margin-top:1px; }
      #pullrol-toast .toast-msg  { flex:1; }
      #pullrol-toast .toast-close {
        background:none; border:none; cursor:pointer;
        color:inherit; opacity:0.5; font-size:12px;
        padding:0; line-height:1; flex-shrink:0; margin-top:1px;
      }
      #pullrol-toast .toast-close:hover { opacity:1; }
    `;
    document.head.appendChild(s);
  }

  document.body.appendChild(toast);

  const dismiss = () => {
    toast.style.animation = "pullrolToastOut 0.18s ease forwards";
    setTimeout(() => toast.remove(), 180);
  };

  toast.querySelector(".toast-close").addEventListener("click", dismiss);
  setTimeout(dismiss, durationMs);
}

function renderFix(issues) {
  if (!issues?.length) { document.getElementById("fix-results").innerHTML = `<p class="empty-state">✅ No fixes needed.</p>`; return; }
  let h = "";
  issues.forEach(i => { h += `<div class="result-card">
    <div class="card-header" style="color:${SEV[i.severity]||'#374151'}">🔧 ${i.title}</div>
    <div class="file-loc">${i.file}:${i.line??'?'}</div>
    <div class="code-label">Fix</div>
    <pre class="code-block">${esc(i.fix)}</pre>
    <button class="copy-btn" data-code="${escA(i.fix)}">Copy fix</button></div>`; });
  document.getElementById("fix-results").innerHTML = h;
  attachCopy("fix-results");
}

function renderTests(tests) {
  if (!tests?.cases?.length) { document.getElementById("tests-results").innerHTML = `<p class="empty-state">No tests generated.</p>`; return; }
  let h = `<div class="result-card"><div class="card-header">🧪 Tests · ${tests.framework}</div>`;
  tests.cases.forEach(t => { h += `<div class="test-case">
    <div class="test-name">${t.name}</div>
    <pre class="code-block">${esc(t.code)}</pre>
    <button class="copy-btn" data-code="${escA(t.code)}">Copy test</button></div>`; });
  h += `</div>`;
  document.getElementById("tests-results").innerHTML = h;
  attachCopy("tests-results");
}

function renderComments(comments) {
  if (!comments?.length) { document.getElementById("comments-results").innerHTML = `<p class="empty-state">No comments.</p>`; return; }
  let h = `<div class="result-card"><div class="card-header">💬 Comments</div>`;
  comments.forEach(c => { h += `<div class="comment-row">
    <div class="file-loc">${c.file}${c.line?`:${c.line}`:''}</div>
    <div class="comment-body">${c.body}</div>
    <button class="copy-btn" data-code="${escA(c.body)}">Copy</button></div>`; });
  h += `</div>`;
  document.getElementById("comments-results").innerHTML = h;
  attachCopy("comments-results");
}

function esc(s="")  { return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
function escA(s="") { return s.replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }
function attachCopy(id) {
  document.querySelectorAll(`#${id} .copy-btn`).forEach(btn => {
    btn.addEventListener("click", () => {
      navigator.clipboard.writeText(btn.dataset.code ?? "");
      const o = btn.textContent; btn.textContent = "Copied!"; btn.style.color = "#22c55e";
      setTimeout(() => { btn.textContent = o; btn.style.color = ""; }, 1500);
    });
  });
}
function switchTab(name) {
  document.querySelectorAll(".pr-tab,.pr-view").forEach(el => el.classList.remove("active"));
  document.querySelector(`[data-tab="${name}"]`)?.classList.add("active");
  document.getElementById(`view-${name}`)?.classList.add("active");
}
function setStatus(text, loading=false) {
  const el = document.getElementById("status-text");
  const dot = document.getElementById("status-dot");
  if (el)  el.textContent = text;
  if (dot) dot.className  = "status-dot" + (loading ? " loading" : "");
}

// ═════════════════════════════════════════════════════════════════════════════
// INIT
// ═════════════════════════════════════════════════════════════════════════════
function init() {
  if (document.getElementById("pullrol-panel")) return;
  const panel  = createPanel();
  const toggle = document.createElement("button");
  toggle.id    = "pullrol-toggle";
  toggle.innerHTML = `<img src="${chrome.runtime.getURL("icons/icon16.png")}" style="width:14px;height:14px;display:block" />`;
  toggle.title = "Pullrol";
  document.body.appendChild(panel);
  document.body.appendChild(toggle);

  toggle.addEventListener("click", () => { panel.classList.toggle("open"); toggle.classList.toggle("open"); });
  document.getElementById("pullrol-close").addEventListener("click",  () => { panel.classList.remove("open"); toggle.classList.remove("open"); });
  document.getElementById("btn-analyze").addEventListener("click", runAnalysis);
  document.getElementById("btn-fix").addEventListener("click",   () => switchTab("fix"));
  document.getElementById("btn-tests").addEventListener("click", () => switchTab("tests"));
  document.querySelectorAll(".pr-tab").forEach(tab => tab.addEventListener("click", () => switchTab(tab.dataset.tab)));

  setTimeout(() => { panel.classList.add("open"); toggle.classList.add("open"); }, 600);

  // Check backend token (non-blocking, updates State.apiReady)
  checkBackendToken();

  // Handle GitHub SPA navigation
  new MutationObserver(() => {
    if (window.location.href.includes("/pull/") && !document.getElementById("pullrol-panel")) {
      setTimeout(init, 1000);
    }
  }).observe(document.body, { childList: true, subtree: false });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
