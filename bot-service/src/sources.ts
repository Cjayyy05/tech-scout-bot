import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, request } from 'undici';
import ipaddr from 'ipaddr.js';
import { Parser } from 'htmlparser2';
import { z } from 'zod';

export const MAX_TEXT = 32_000;
const MAX_BYTES = 2_000_000;

export function publicAddress(value: string) {
  const ip = ipaddr.process(value);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' ||
    (ip as ipaddr.IPv6).match(ipaddr.parse('2000::') as ipaddr.IPv6, 3));
}

export function parseSource(input: string) {
  const u = new URL(input.trim());
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port ||
      input.length > 1800 || !host || host === 'localhost' || host.endsWith('.localhost') ||
      (isIP(host) && !publicAddress(host))) throw new Error('Expected a public HTTP(S) URL');
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) {
    if (/^(utm_.*|fbclid|gclid)$/i.test(k)) u.searchParams.delete(k);
  }
  if (/^(www\.)?github\.com$/i.test(host)) {
    const [owner, name] = u.pathname.split('/').slice(1);
    const repo = name?.replace(/\.git$/i, '');
    if (owner && repo && /^[\w-]+$/.test(owner) && /^[\w.-]+$/.test(repo) &&
        !/^(topics|orgs|users|settings|marketplace|features|collections|sponsors|search)$/i.test(owner)) {
      const slug = (owner + '/' + repo).toLowerCase();
      return { url: 'https://github.com/' + slug, slug };
    }
  }
  return { url: u.href, slug: undefined };
}

export const sourceUrl = z.string().trim().transform((input, ctx) => {
  try { return parseSource(input).url; }
  catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid or non-public source URL' });
    return z.NEVER;
  }
});

// Resolve in the socket lookup itself so a second DNS answer cannot change the destination.
const agent = new Agent({
  connect: {
    timeout: 8000,
    autoSelectFamily: false,
    lookup(hostname, _options, done) {
      void lookup(hostname, { all: true, order: 'ipv4first' }).then(records => {
        const first = records[0];
        if (!first || records.some(r => !publicAddress(r.address))) {
          return done(new Error('Blocked non-public address'), '', 4);
        }
        done(null, first.address, first.family);
      }, err => done(err, '', 4));
    },
  },
});

type Read = (url: string, headers: Record<string, string>) => Promise<{ text: string; type: string }>;

export const download: Read = async (url, headers) => {
  let target = new URL(url);
  const signal = AbortSignal.timeout(20_000);
  for (let hop = 0; hop <= 4; hop++) {
    parseSource(target.href); // Includes literal IPs, which bypass socket lookup.
    const res = await request(target, {
      dispatcher: agent, signal, method: 'GET',
      headers: { 'user-agent': 'TechSourceFinder/1.0', 'accept-encoding': 'identity', ...headers },
    });
    const { statusCode, body } = res;
    if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
      body.destroy();
      const next = new URL(String(res.headers.location), target);
      if (next.origin !== target.origin) headers = {};
      target = next;
      continue;
    }
    if (statusCode !== 200) {
      body.destroy();
      throw new Error('Source returned HTTP ' + statusCode);
    }
    const parts: Buffer[] = [];
    let total = 0;
    for await (const part of body) {
      total += part.length;
      if (total > MAX_BYTES) throw new Error('Source exceeds 2 MB');
      parts.push(part);
    }
    return { text: Buffer.concat(parts).toString('utf8'), type: String(res.headers['content-type'] ?? '') };
  }
  throw new Error('Too many redirects');
};

function excerpt(text: string) {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) throw new Error('Source has no readable text');
  return { text: clean.slice(0, MAX_TEXT), truncated: clean.length > MAX_TEXT };
}

export async function readSource(input: string, token?: string, read: Read = download) {
  const { url, slug } = parseSource(input);
  if (slug) {
    const api = 'https://api.github.com/repos/' + slug;
    const headers: Record<string, string> = token ? { authorization: 'Bearer ' + token } : {};
    const [meta, raw] = await Promise.all([
      read(api, headers), read(api + '/readme', { ...headers, accept: 'application/vnd.github.raw+json' }),
    ]);
    const info = z.object({
      full_name: z.string(), stargazers_count: z.number(), language: z.string().nullable(),
      private: z.literal(false),
    }).parse(JSON.parse(meta.text));
    return { url, title: info.full_name, stars: info.stargazers_count, language: info.language, ...excerpt(raw.text) };
  }
  const { text, type } = await read(url, {});
  if (/^text\/(plain|markdown)/i.test(type)) return { url, title: new URL(url).host, ...excerpt(text) };
  if (!/^(text\/html|application\/xhtml\+xml)/i.test(type)) throw new Error('Expected HTML or text');
  const ignored = new Set(['script','style','nav','noscript','svg','form','footer','aside','iframe','template']);
  let hidden = 0, main = 0, heading = 0;
  let title = '', all = '', content = '';
  function append(value: string) {
    if (hidden) return;
    if (heading) { title += value; return; }
    if (main) content += value;
    all += value;
  }
  new Parser({
    onopentag(name) {
      if (ignored.has(name)) hidden++;
      if (name === 'title') heading++;
      if (name === 'article' || name === 'main') main++;
    },
    ontext: append,
    onclosetag(name) {
      if (/^(p|br|h[1-6]|div|li|pre|section|article)$/.test(name)) append('\n');
      if (ignored.has(name)) hidden--;
      if (name === 'title') heading--;
      if (name === 'article' || name === 'main') main--;
    },
  }).end(text);
  return { url, title: title.trim().slice(0, 240) || new URL(url).host, ...excerpt(content.trim() || all) };
}
