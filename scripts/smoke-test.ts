import assert from 'node:assert/strict';
import { formatBrief } from '../bot-service/src/discord.js';
import { generate, scout, script, validate, type Brief } from '../bot-service/src/gemini.js';
import { readSource } from '../bot-service/src/sources.js';

const githubOnly = process.argv.includes('--github-only');
const url = process.argv.find(s => s.startsWith('https://')) ?? 'https://github.com/n8n-io/n8n';
const source = await readSource(url, process.env.GITHUB_TOKEN);
assert('stars' in source && source.text.length > 0, 'Expected a public GitHub repository');
console.log('README fetched', source.title, source.stars, source.text.length);
if (!githubOnly) {
  const key = process.env.GEMINI_API_KEY;
  assert(key, 'Set GEMINI_API_KEY in .env or use --github-only');
  const score = validate(scout, await generate('scout', {
    title: source.title, url: source.url, points: source.stars, origin: 'github',
    description: source.text.slice(0, 800),
  }, key, process.env.GEMINI_MODEL));
  assert(score.ok, 'Invalid Gemini score');
  console.log('Score', score.data.score, score.data.category);
  const result = validate(script, await generate('script', source, key, process.env.GEMINI_MODEL));
  assert(result.ok, 'Invalid Gemini script');
  const brief: Brief = { ...result.data, source_url: source.url };
  const message = formatBrief(brief);
  assert(message.embeds?.length === 1 && message.files?.length === 1);
  console.log(JSON.stringify(message.embeds, null, 2));
  console.log('Brief and preview OK. No Discord message sent.');
}
