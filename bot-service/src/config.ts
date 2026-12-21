import { z } from 'zod';
import { DEFAULT_MODEL } from './gemini.js';

const snowflake = z.string().regex(/^\d{17,20}$/);
export const settings = z.object({
  DISCORD_OWNER_ID: snowflake,
  DISCORD_BOT_TOKEN: z.string().min(20), DISCORD_GUILD_ID: snowflake, DISCORD_CHANNEL_ID: snowflake,
  GEMINI_API_KEY: z.string().min(10), GEMINI_MODEL: z.string().regex(/^[\w.-]+$/).default(DEFAULT_MODEL),
  GITHUB_TOKEN: z.string().optional(),
  INTERNAL_SECRET: z.string().min(32), WEBHOOK_SECRET: z.string().min(32),
  N8N_INTERNAL_URL: z.url({ protocol: /^https?$/ }),
  SCOUT_WEBHOOK_PATH: z.string().regex(/^[\w-]+$/), SCRIPT_WEBHOOK_PATH: z.string().regex(/^[\w-]+$/),
  SQLITE_PATH: z.string().default('./data/tech.sqlite'),
});
export type Config = z.infer<typeof settings>;
