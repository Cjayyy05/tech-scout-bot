import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { candidate, generate, scout, script, validate, type Brief } from './gemini.js';
import { readSource, sourceUrl, MAX_TEXT } from './sources.js';
import type { Store } from './store.js';
import type { Config } from './config.js';

const urls = z.array(sourceUrl).max(150);
const source = z.object({
  url: sourceUrl, text: z.string().min(1).max(MAX_TEXT), title: z.string().max(300),
  stars: z.number().optional(), language: z.string().nullable().optional(), truncated: z.boolean(),
});
const runId = z.string().max(100).default('');
interface Integrations {
  ready(): boolean;
  publish(brief: Brief): Promise<string>;
  pitch(url: string, message: string): Promise<string>;
  ai?: typeof generate;
  read?: typeof readSource;
}

export function createApi(config: Config, store: Store, io: Integrations) {
  const app = Fastify({ bodyLimit: 512_000 });
  const secret = Buffer.from(config.INTERNAL_SECRET);
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz') return;
    const provided = Buffer.from(String(req.headers['x-internal-key'] ?? ''));
    if (provided.length !== secret.length || !timingSafeEqual(secret, provided))
      return reply.code(401).send({ error: 'Unauthorized' });
  });
  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    const invalid = error instanceof z.ZodError || (error.statusCode ?? 500) < 500;
    const message = invalid ? 'Invalid request' :
      /^(Source |Gemini returned |Too many redirects|Expected HTML|Blocked non-public)/.test(error.message)
        ? error.message : 'Upstream or storage failure';
    console.error(req.routeOptions.url, message, error.name);
    reply.code(invalid ? 400 : 502).send({ error: message });
  });
  app.get('/healthz', async (_, reply) => {
    store.stats();
    const ok = io.ready();
    return reply.code(ok ? 200 : 503).send({ ok });
  });
  app.post('/api/trends', async req => {
    const input = z.object({ repos: z.array(z.object({
      url: sourceUrl, stars: z.number().int().nonnegative(),
    })).max(100) }).parse(req.body);
    return { trends: store.growth(input.repos) };
  });
  app.post('/api/dedupe/check', async req => {
    if (req.body && typeof req.body === 'object' && 'candidates' in req.body) {
      const batch = z.array(z.unknown()).max(150).parse(req.body.candidates);
      const unique = new Map<string, z.infer<typeof candidate>>();
      for (const item of batch) {
        const parsed = candidate.safeParse(item);
        if (parsed.success && !unique.has(parsed.data.url)) unique.set(parsed.data.url, parsed.data);
      }
      const unseen = store.unseen([...unique.keys()]);
      return { candidates: unseen.slice(0, 10).map(url => unique.get(url)) };
    }
    const input = z.object({ urls }).parse(req.body);
    return { unseen: store.unseen(input.urls) };
  });
  app.post('/api/dedupe/mark', async req => {
    const input = z.object({ urls, limit: z.number().int().positive().max(150).optional(), run: runId }).parse(req.body);
    return { claimed: store.mark(input.urls, input.limit, input.run) };
  });
  app.get('/api/readme', async req => {
    const { url } = z.object({ url: sourceUrl }).parse(req.query);
    return (io.read ?? readSource)(url, config.GITHUB_TOKEN);
  });
  for (const kind of ['scout', 'script'] as const) {
    app.post('/api/generate/' + kind, async req => {
      const input = (kind === 'scout' ? candidate : source).parse(req.body);
      const ai = io.ai ?? generate;
      let raw = await ai(kind, input, config.GEMINI_API_KEY, config.GEMINI_MODEL);
      if (!validate(kind === 'scout' ? scout : script, raw).ok) {
        raw = await ai(kind, input, config.GEMINI_API_KEY, config.GEMINI_MODEL);
      }
      return { raw, url: input.url };
    });
    app.post('/api/validate/' + kind, async req => {
      const { raw, url } = z.object({ raw: z.unknown(), url: sourceUrl.optional() }).parse(req.body);
      const result = kind === 'scout' ? validate(scout, raw) : validate(script, raw);
      if (!result.ok) {
        store.log('invalid_' + kind, { url, error: result.error });
        return result;
      }
      // A model-generated link must never replace the requested source.
      if ('source_url' in result.data) {
        const parsed = sourceUrl.safeParse(url ?? result.data.source_url);
        if (!parsed.success) return { ok: false, error: 'Invalid source URL' };
        result.data.source_url = parsed.data;
      }
      return { ...result, url };
    });
  }
  app.post('/api/pitch', async req => {
    const { url, message } = z.object({ url: sourceUrl, message: z.string().min(1).max(4096) }).parse(req.body);
    return { messageId: await io.pitch(url, message) };
  });
  app.post('/api/publish', async req => {
    const { brief, run } = z.object({ brief: script, run: runId }).parse(req.body);
    brief.source_url = sourceUrl.parse(brief.source_url);
    const messageId = await io.publish(brief);
    store.scripted(brief.source_url, run);
    return { messageId };
  });
  app.post('/api/log', async req => {
    const entry = z.object({
      event: z.enum(['error','skipped','approved','empty','invalid']),
      run: runId, detail: z.string().max(5000),
    }).parse(req.body);
    store.log(entry.event, entry);
    return { ok: true };
  });
  return app;
}
