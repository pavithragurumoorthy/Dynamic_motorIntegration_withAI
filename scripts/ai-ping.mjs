import { askAI, parseJson } from '../ai/client.mjs';

const { provider, text } = await askAI('Reply with exactly this JSON: {"ok": true}');
console.log('provider used:', provider);
console.log(parseJson(text));
