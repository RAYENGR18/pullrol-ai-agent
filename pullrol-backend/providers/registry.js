// providers/registry.js
// Central registry of all supported LLM providers.
// To add a new provider: just add one entry to PROVIDERS below.
// No other file needs to change.

export const PROVIDERS = {

  // ── Groq (FREE - no credit card) ────────────────────────────────────────
  groq: {
    name: "Groq",
    baseURL: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
    defaultModel: "llama-3.3-70b-versatile",
    supportsJsonMode: true,
    models: [
      "llama-3.3-70b-versatile",   // Best quality (recommended)
      "llama-3.1-8b-instant",      // Fastest
      "mixtral-8x7b-32768",        // Good for long diffs
      "gemma2-9b-it",              // Lightweight
    ],
  },

  // ── Anthropic / Claude ───────────────────────────────────────────────────
  anthropic: {
    name: "Anthropic",
    baseURL: null,                  // Uses dedicated SDK, not OpenAI-compat
    envKey: "ANTHROPIC_API_KEY",
    defaultModel: "claude-3-5-haiku-20241022",
    supportsJsonMode: false,        // Claude uses system prompt instruction instead
    models: [
      "claude-3-5-haiku-20241022",  // Fast + cheap (recommended)
      "claude-3-5-sonnet-20241022", // Best quality
      "claude-3-opus-20240229",     // Most powerful
    ],
  },

  // ── OpenAI ───────────────────────────────────────────────────────────────
  openai: {
    name: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    supportsJsonMode: true,
    models: [
      "gpt-4o-mini",  // Cheap
      "gpt-4o",       // Best quality
      "gpt-3.5-turbo",
    ],
  },

  // ── Google Gemini (OpenAI-compatible endpoint) ───────────────────────────
  gemini: {
    name: "Google Gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    defaultModel: "gemini-1.5-flash",
    supportsJsonMode: true,
    models: [
      "gemini-1.5-flash",  // Free tier available
      "gemini-1.5-pro",
      "gemini-2.0-flash-exp",
    ],
  },

  // ── Mistral ──────────────────────────────────────────────────────────────
  mistral: {
    name: "Mistral AI",
    baseURL: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    defaultModel: "mistral-small-latest",
    supportsJsonMode: true,
    models: [
      "mistral-small-latest",
      "mistral-medium-latest",
      "mistral-large-latest",
    ],
  },

  // ── Ollama (100% local, no API key needed) ───────────────────────────────
  ollama: {
    name: "Ollama (local)",
    baseURL: "http://localhost:11434/v1",
    envKey: null,               // No API key needed for local
    defaultModel: "llama3.2",
    supportsJsonMode: false,
    models: [
      "llama3.2",
      "codellama",
      "deepseek-coder",
      "qwen2.5-coder",
    ],
  },

};

// Returns the config for a given provider name, throws if unknown
export function getProviderConfig(providerName) {
  const config = PROVIDERS[providerName.toLowerCase()];
  if (!config) {
    const available = Object.keys(PROVIDERS).join(", ");
    throw new Error(`Unknown provider "${providerName}". Available: ${available}`);
  }
  return config;
}

// Returns the first provider that has its API key set in the environment
export function autoDetectProvider() {
  for (const [name, config] of Object.entries(PROVIDERS)) {
    if (config.envKey === null) continue; // skip Ollama in auto-detect
    if (process.env[config.envKey]) return name;
  }
  return "mock"; // final fallback
}
