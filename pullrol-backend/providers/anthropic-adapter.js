// providers/anthropic-adapter.js
// Dedicated adapter for Anthropic's Claude models.
// Uses the official @anthropic-ai/sdk (different API shape from OpenAI).

import Anthropic from "@anthropic-ai/sdk";

export async function callAnthropic({ apiKey, model, systemPrompt, userPrompt }) {
  const client = new Anthropic({ apiKey });

  const msg = await client.messages.create({
    model,
    max_tokens: 2048,
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
  });

  if (!msg.content?.[0]?.text) {
    throw new Error("Empty response from Anthropic");
  }

  return {
    text:         msg.content[0].text,
    model:        msg.model,
    inputTokens:  msg.usage.input_tokens,
    outputTokens: msg.usage.output_tokens,
  };
}
