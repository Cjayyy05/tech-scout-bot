import { createApi } from './api.js';
import { settings } from './config.js';
import { discord } from './discord.js';
import { openStore } from './store.js';

const parsed = settings.safeParse(process.env);
if (!parsed.success) {
  console.error('Check environment variables:', parsed.error.issues.map(i => i.path.join('.')).join(', '));
  process.exit(1);
}
const config = parsed.data;
const store = openStore(config.SQLITE_PATH);
const bot = discord(config, store);
const app = createApi(config, store, bot);
async function stop() {
  await app.close();
  await bot.stop();
  store.close();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop());
try {
  await app.listen({ host: '0.0.0.0', port: 3000 });
  await bot.start();
} catch {
  console.error('Startup failed. Check Discord credentials, connectivity, and the listening port.');
  await stop();
  process.exitCode = 1;
}
