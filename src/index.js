import { bot } from './bot.js';
import { migrate, closeDb } from './db.js';

if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN is required');

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`Received ${signal}; stopping DuoListo...`);
  try { await bot.stop(); } catch {}
  try { await closeDb(); } catch (error) { console.error('Database shutdown error:', error); }
  process.exit(0);
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

await migrate();
const me = await bot.api.getMe();
console.log(`DuoListo started as @${me.username}`);
await bot.start({ onStart: () => console.log('Long polling is active.') });
