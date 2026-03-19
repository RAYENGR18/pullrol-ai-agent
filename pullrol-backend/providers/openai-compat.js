// providers/openai-compat.js
// Generic adapter for any provider that uses the OpenAI API format.
// Works with: Groq, OpenAI, Gemini, Mistral, and most new LLM APIs.

export async function callOpenAICompat({ baseURL, apiKey, model, systemPrompt, userPrompt, supportsJsonMode }) {
  const body = {
    model,
    temperature: 0.2,
    max_tokens: 2048,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user",   content: userPrompt   },
    ],
  };

  // json_object mode guarantees valid JSON back — use it when supported
  if (supportsJsonMode) {
    body.response_format = { type: "json_object" };
  }

  const headers = {
    "Content-Type": "application/json",
    ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
  };

  const res = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }

  const data = await res.json();

  if (!data.choices?.[0]?.message?.content) {
    throw new Error("Empty response from API");
  }

  return {
    text:         data.choices[0].message.content,
    model:        data.model ?? model,
    inputTokens:  data.usage?.prompt_tokens     ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}
