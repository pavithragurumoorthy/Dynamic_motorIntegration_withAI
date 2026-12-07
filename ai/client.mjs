import axios from 'axios';

try { process.loadEnvFile('.env'); } catch {}

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash,gemini-3.1-flash-lite')
  .split(',').map((s) => s.trim()).filter(Boolean);
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5-coder:3b';

// Best-effort masking before anything leaves the machine
export function redact(text) {
  return String(text)
    // typed / auto-filled textbox values (names, addresses, chassis...) -> keep only "filled"
    .replace(/^(\s*- textbox\b[^\n]*?):[ \t]+\S[^\n]*$/gm, '$1: [FILLED]')
    // value shown as a "text:" child under a textbox with a placeholder (e.g. auto-filled address)
    .replace(/(^[ \t]*- \/placeholder:[^\n]*\n[ \t]*- text:)[^\n]*/gm, '$1 [FILLED]')
    // owner name paragraph on the quotes page
    .replace(/(- paragraph: Owner\n(?:[ \t]*- separator\n)?[ \t]*- paragraph:)[^\n]*/g, '$1 [NAME]')
    .replace(/\b[6-9]\d{9}\b/g, '[MOBILE]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[EMAIL]')
    .replace(/(?<!e\.g\. )\b[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}\b/g, '[REGNO]')
    .replace(/(?<!e\.g\. )\b(?=[A-Z0-9]*\d)[A-Z0-9]{10,20}\b/g, '[ID]');
}

export function parseJson(text) {
  const clean = String(text).replace(/```json|```/g, '').trim();
  try { return JSON.parse(clean); } catch {}
  const s = clean.indexOf('{');
  const e = clean.lastIndexOf('}');
  if (s >= 0 && e > s) return JSON.parse(clean.slice(s, e + 1));
  throw new Error('AI did not return valid JSON');
}

const describe = (err) =>
  err.response
    ? `HTTP ${err.response.status} ${String(err.response.data?.error?.message ?? '').slice(0, 160)}`
    : err.message;

async function callGemini(model, prompt, system, json) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 4096,
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const { data } = await axios.post(url, body, {
    headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
    timeout: 90_000,
  });
  const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  if (!text) throw new Error('empty response');
  return text;
}

async function callOllama(prompt, system, json) {
  const { data } = await axios.post(
    `${OLLAMA_URL}/api/generate`,
    {
      model: OLLAMA_MODEL,
      prompt,
      system,
      stream: false,
      ...(json ? { format: 'json' } : {}),
      options: { temperature: 0.2 },
    },
    { timeout: 600_000 }
  );
  if (!data.response) throw new Error('empty response');
  return data.response;
}

export async function askAI(prompt, { system, json = true } = {}) {
  const errors = [];

  if (GEMINI_KEY) {
    for (const model of GEMINI_MODELS) {
      try {
        return { provider: `gemini:${model}`, text: await callGemini(model, prompt, system, json) };
      } catch (err) {
        errors.push(`gemini:${model} -> ${describe(err)}`);
      }
    }
  } else {
    errors.push('gemini -> GEMINI_API_KEY not set (skipped)');
  }

  try {
    return { provider: `ollama:${OLLAMA_MODEL}`, text: await callOllama(prompt, system, json) };
  } catch (err) {
    errors.push(`ollama:${OLLAMA_MODEL} -> ${describe(err)}`);
  }

  throw new Error('All AI providers failed:\n  ' + errors.join('\n  '));
}
