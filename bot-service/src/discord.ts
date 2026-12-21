import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  AttachmentBuilder, Client, EmbedBuilder, Events, GatewayIntentBits, MessageFlags,
  SlashCommandBuilder, type MessageCreateOptions, type RESTOptions,
} from 'discord.js';
import type { Brief } from './gemini.js';
import { sourceUrl } from './sources.js';
import type { Store } from './store.js';
import type { Config } from './config.js';

const clip = (s: string, n: number) => s.length <= n ? s : s.slice(0, n - 1) + '…';
export function formatBrief(b: Brief): MessageCreateOptions {
  const hooks = b.hooks.map((s, i) => (i + 1) + '. ' + s).join('\n');
  const cues = b.visual_cues.map(s => '- ' + s).join('\n');
  const tags = b.tags.join(' · ');
  const md = ['# ' + b.title, b.source_url, b.summary, '## Opening hooks', hooks, '## 45-second narration',
    b.script_45s, '## B-roll', cues, '## Tags', tags].join('\n\n');
  const embed = new EmbedBuilder().setColor(0x16a085).setTitle(b.title).setURL(b.source_url)
    .setDescription(clip(b.summary, 700) + '\n\n**45-second narration**\n' + clip(b.script_45s, 1950))
    .addFields(
      { name: 'Opening hooks', value: clip(hooks, 950) },
      { name: 'B-roll', value: clip(cues, 850) },
      { name: 'Tags', value: clip(tags, 450) },
    ).setFooter({ text: 'Full brief attached' });
  return { embeds: [embed], files: [new AttachmentBuilder(Buffer.from(md), { name: 'brief.md' })],
    allowedMentions: { parse: [] } };
}

const commands = [
  new SlashCommandBuilder().setName('script').setDescription('Write a short tech video brief')
    .addStringOption(o => o.setName('url').setDescription('Public repo or article').setRequired(true).setMaxLength(1800)),
  new SlashCommandBuilder().setName('scout').setDescription('Find fresh pitches now'),
  new SlashCommandBuilder().setName('status').setDescription('Check bot health and source counts'),
];

export function createDiscordClient() {
  // Use the same native implementation for FormData and the multipart upload.
  return new Client({
    intents: [GatewayIntentBits.Guilds],
    // discord.js types its fetch hook against a separate version of Undici.
    rest: { makeRequest: fetch as unknown as RESTOptions['makeRequest'] },
  });
}

export function authorized(config: Config, user: string, guild: string | null, channel: string | null) {
  return user === config.DISCORD_OWNER_ID && guild === config.DISCORD_GUILD_ID &&
    channel === config.DISCORD_CHANNEL_ID;
}

export function discord(config: Config, store: Store) {
  const client = createDiscordClient();
  const recent: number[] = [];
  async function queue(path: string, payload: {url?:string}) {
    const res = await fetch(new URL('/webhook/' + path, config.N8N_INTERNAL_URL), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', 'X-Tech-Key': config.WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error('Webhook failed');
  }
  let registered = false;
  client.once(Events.ClientReady, async ready => {
    try {
      const guild = await ready.guilds.fetch(config.DISCORD_GUILD_ID);
      for (const command of commands) await guild.commands.create(command.setDefaultMemberPermissions(0n).toJSON());
      registered = true;
      console.info('Discord guild commands ready');
    } catch {
      console.error('Cannot register commands. Check guild ID and installation scopes.');
    }
  });
  client.on(Events.Error, e => console.error('Discord connection error', e.name));
  client.on(Events.InteractionCreate, async i => {
    if (!i.isChatInputCommand() && !i.isButton()) return;
    if (!authorized(config, i.user.id, i.guildId, i.channelId)) {
      await i.reply({ content: 'This bot is private.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return;
    }
    const action = i.isButton() ? i.customId : i.commandName;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      if (i.isButton()) {
        if (i.message.author.id !== client.user?.id || !['pitch-write','pitch-skip'].includes(action)) {
          await i.editReply('Unknown pitch.');
          return;
        }
        const url = store.takePitch(i.message.id);
        if (!url) { await i.editReply('Expired or already handled.'); return; }
        const write = action === 'pitch-write';
        store.log(write ? 'approved' : 'skipped', {url, messageId:i.message.id});
        await i.message.edit({ components: [] }).catch(() => {});
        if (write) await queue(config.SCRIPT_WEBHOOK_PATH, { url });
        await i.editReply(write ? 'Script queued.' : 'Skipped.');
        return;
      }
      if (!commands.some(c => c.name === i.commandName)) return;
      if (i.commandName === 'status') {
        const { seen, scripted } = store.stats();
        const healthy = await fetch(new URL('/healthz', config.N8N_INTERNAL_URL),
          { signal: AbortSignal.timeout(4000) }).then(r => r.ok).catch(() => false);
        await i.editReply(`Discord online · SQLite online · n8n ${healthy ? 'online' : 'unreachable'} · ${seen} seen · ${scripted} scripted`);
        return;
      }
      const payload: { url?: string } = {};
      if (i.commandName === 'script') {
        const parsed = sourceUrl.safeParse(i.options.getString('url', true));
        if (!parsed.success) { await i.editReply('Provide a public HTTP or HTTPS URL.'); return; }
        payload.url = parsed.data;
      }
      const path = i.commandName === 'script' ? config.SCRIPT_WEBHOOK_PATH : config.SCOUT_WEBHOOK_PATH;
      const now = Date.now();
      while (recent.length && recent[0]! <= now - 60_000) recent.shift();
      if (recent.length >= 3) { await i.editReply('Please wait a minute before requesting more.'); return; }
      recent.push(now);
      await queue(path, payload);
      await i.editReply(payload.url ? 'Queued. The brief will appear here.' : 'Scout started. Fresh pitches will appear here.');
    } catch {
      store.log('command_error', { command: action });
      await i.editReply('Request failed. Check n8n and the bot logs.').catch(() => {});
    }
  });
  return {
    start: () => client.login(config.DISCORD_BOT_TOKEN),
    ready: () => registered && client.isReady(),
    stop: () => client.destroy(),
    async pitch(url: string, message: string) {
      const channel = await client.channels.fetch(config.DISCORD_CHANNEL_ID);
      if (!channel?.isSendable() || !('guildId' in channel) || channel.guildId !== config.DISCORD_GUILD_ID)
        throw new Error('Invalid Discord output channel');
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('pitch-write').setLabel('Write Script').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('pitch-skip').setLabel('Skip').setStyle(ButtonStyle.Secondary),
      );
      const sent = await channel.send({ embeds: [new EmbedBuilder().setDescription(message)],
        components: [row], allowedMentions: { parse: [] } });
      store.rememberPitch(sent.id, url);
      return sent.id;
    },
    async publish(brief: Brief) {
      const channel = await client.channels.fetch(config.DISCORD_CHANNEL_ID);
      if (!channel?.isSendable() || !('guildId' in channel) || channel.guildId !== config.DISCORD_GUILD_ID)
        throw new Error('Invalid Discord output channel');
      return (await channel.send(formatBrief(brief))).id;
    },
  };
}
