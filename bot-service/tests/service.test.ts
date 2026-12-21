import { it, expect, vi, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { authorized, createDiscordClient, formatBrief } from '../src/discord.js';
import { AttachmentBuilder, MessagePayload } from 'discord.js';
import { generate, scout, script, validate, type Brief } from '../src/gemini.js';
import { openStore } from '../src/store.js';
import { settings } from '../src/config.js';
import { createApi } from '../src/api.js';

const score = { score:8, category:'Tools', why_it_matters:'It saves time', one_line_pitch:'Show a demo', demo_potential:'high' };
const brief: Brief = { title:'Tiny tools', summary:'A useful tool', hooks:['a','b','c'],
  script_45s:'Try the tool', visual_cues:['Terminal'], source_url:'https://example.org/', tags:['tech'] };

it('validates strict schemas and repairs common model syntax errors', () => {
  expect(validate(scout, '\x60\x60\x60json\n'+JSON.stringify(score).replace('}',',}')+'\n\x60\x60\x60'))
    .toEqual({ok:true,data:score});
  for (const s of [{score:0},{score:11},{score:'9'},{score:2.5},{category:' '},{extra:1},{demo_potential:'great'}])
    expect(validate(scout, {...score,...s}).ok).toBe(false);
  expect(validate(script, JSON.stringify(brief)).ok).toBe(true);
  for (const b of [{hooks:['x']},{hooks:['a','b','c','d']},{visual_cues:[]},{source_url:'file:///a'},{tags:[3]},{extra:1}])
    expect(validate(script, {...brief,...b}).ok).toBe(false);
  expect(validate(script,'{{').ok).toBe(false);
});

it.each(['scout','script'] as const)('requests Gemini JSON using the strict %s schema', async kind => {
  const answer = JSON.stringify(kind === 'scout' ? score : brief);
  const send: typeof fetch = async (target, init) => {
    expect(String(target)).toContain('models/model:generateContent');
    const {generationConfig: config} = JSON.parse(String(init?.body));
    expect(config.responseMimeType).toBe('application/json');
    expect(config.responseJsonSchema.additionalProperties).toBe(false);
    expect(config.responseJsonSchema.required.sort()).toEqual(Object.keys(JSON.parse(answer)).sort());
    if (kind === 'script') expect(config.responseJsonSchema.properties.hooks).toMatchObject({minItems:3,maxItems:3});
    return Response.json({candidates:[{content:{parts:[{text:answer}]}}]});
  };
  expect(await generate(kind, {}, 'dummy','model',send)).toBe(answer);
});

it('sends the preview and Markdown as multipart data over the Discord HTTP transport', async () => {
  let body = '', contentType = '';
  const server = createServer((req, res) => {
    contentType = req.headers['content-type'] ?? '';
    req.setEncoding('utf8');
    req.on('data', part => { body += part; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  const client = createDiscordClient();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No mock server address');
    client.rest.options.api = 'http://127.0.0.1:' + address.port;
    client.rest.setToken('mock');
    const message = formatBrief(brief);
    const attachment = message.files?.[0];
    if (!(attachment instanceof AttachmentBuilder)) throw Error('Missing brief attachment');
    const files = [await MessagePayload.resolveFile({
      attachment: attachment.attachment, name: attachment.name ?? undefined,
    })];
    await client.rest.post('/channels/123456789123456789/messages', { files, body: { embeds: message.embeds } });
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(body).toContain('filename="brief.md"');
    expect(body).toContain('name="payload_json"');
    expect(body).toContain(brief.script_45s);
  } finally {
    server.close();
    await client.destroy();
  }
});

it('keeps Discord within individual and aggregate limits and attaches the uncut script', () => {
  const b = { ...brief, title:'a'.repeat(240), summary:'s'.repeat(1500),
    script_45s:'x'.repeat(11990)+'THE END', hooks:Array(3).fill('h'.repeat(300)),
    visual_cues:Array(12).fill('b'.repeat(500)), tags:Array(15).fill('z'.repeat(80)) };
  const message = formatBrief(b);
  const [embed] = JSON.parse(JSON.stringify(message.embeds));
  expect((message.content ?? '').length).toBeLessThanOrEqual(2000);
  expect(embed.description.length).toBeLessThanOrEqual(4096);
  let count = embed.title.length + embed.description.length + embed.footer.text.length;
  for (const f of embed.fields) {
    expect(f.value.length).toBeLessThanOrEqual(1024);
    count += f.name.length+f.value.length;
  }
  expect(count).toBeLessThanOrEqual(6000);
  expect(String((message.files?.[0] as {attachment:Buffer}).attachment)).toContain('THE END');
});

const config = settings.parse({
  DISCORD_OWNER_ID:'3'.repeat(18),
  INTERNAL_SECRET:'i'.repeat(32), WEBHOOK_SECRET:'w'.repeat(32), GEMINI_API_KEY:'t'.repeat(16),
  DISCORD_BOT_TOKEN:'t'.repeat(32), DISCORD_GUILD_ID:'1'.repeat(18), DISCORD_CHANNEL_ID:'2'.repeat(18),
  N8N_INTERNAL_URL:'http://n8n:5678', SCOUT_WEBHOOK_PATH:'scout', SCRIPT_WEBHOOK_PATH:'script',
});
const cleanups: (()=>Promise<void>)[] = [];
afterEach(async () => { for(const fn of cleanups.splice(0)) await fn(); });
it('requires the exact owner, guild and channel for both buttons and commands', () => {
  const {DISCORD_OWNER_ID:user,DISCORD_GUILD_ID:guild,DISCORD_CHANNEL_ID:channel} = config;
  expect(authorized(config,user,guild,channel)).toBe(true);
  expect(authorized(config,'9'.repeat(18),guild,channel)).toBe(false);
  expect(authorized(config,user,null,channel)).toBe(false);
  expect(authorized(config,user,guild,'9'.repeat(18))).toBe(false);
  expect(settings.safeParse({...config,DISCORD_OWNER_ID:undefined}).success).toBe(false);
});

function setup() {
  const store = openStore(':memory:');
  const publish = vi.fn(async ()=>'message');
  const ai = vi.fn(async ()=>'not json');
  const app = createApi(config,store,{ready:()=>true,publish,ai,pitch:vi.fn()});
  cleanups.push(async()=>{ await app.close(); store.close(); });
  async function post(path:string,payload:Record<string,unknown>) {
    const res = await app.inject({method:'POST',url:'/api/'+path,payload,headers:{'x-internal-key':config.INTERNAL_SECRET}});
    expect(res.statusCode).toBe(200);
    return res.json();
  }
  return {app,post,ai,publish,store};
}

it('guards internal endpoints and filters bad and duplicate candidates', async () => {
  const {app,post} = setup();
  expect((await app.inject({url:'/api/readme'})).statusCode).toBe(401);
  const item = {origin:'hn',title:'Story',url:'https://example.org'};
  const {candidates} = await post('dedupe/check',{candidates:[item,item,{...item,url:'http://localhost'}]});
  expect(candidates).toHaveLength(1);
  expect(await post('dedupe/mark',{urls:[item.url]})).toEqual({claimed:[brief.source_url]});
  expect(await post('dedupe/check',{urls:[item.url]})).toEqual({unseen:[]});
});
it('retries malformed output once, then returns a non-fatal invalid result', async () => {
  const {ai,post} = setup();
  const raw = await post('generate/scout',{url:brief.source_url,title:brief.title,origin:'hn'});
  expect(ai).toHaveBeenCalledTimes(2);
  expect((await post('validate/scout',raw)).ok).toBe(false);
  expect((await post('validate/script',{raw:null})).ok).toBe(false);
});
it('pins model output to the requested URL and only counts successful posts', async () => {
  const {store,publish,post,app} = setup();
  const {data} = await post('validate/script',{raw:brief,url:'https://example.com'});
  expect(data.source_url).toBe('https://example.com/');
  publish.mockRejectedValueOnce(new Error('Discord unavailable'));
  const response = await app.inject({method:'POST',url:'/api/publish',headers:{'x-internal-key':config.INTERNAL_SECRET},payload:{brief:data}});
  expect(response.statusCode).toBe(502);
  expect(store.stats().scripted).toBe(0);
  await post('publish',{brief:data});
  expect(store.stats()).toEqual({seen:1,scripted:1});
});
