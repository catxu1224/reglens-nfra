import { createApp } from './app.mjs';
import { createPool, migrate } from './db.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const pool = createPool();
if (!pool && process.env.REGWIKI_PRIVATE_SEED_PATH) throw new Error('RegWiki private seed requires DATABASE_URL.');
const production = process.env.NODE_ENV === 'production';
const seedLegacy = process.env.SEED_ON_START !== '0';
const seedPenalties = process.env.REGLENS_SEED_ON_START === '1'
  || (!production && seedLegacy && process.env.REGLENS_SEED_ON_START == null);
const seedRegWiki = process.env.REGWIKI_SEED_ON_START === '1'
  || (process.env.REGWIKI_SEED_ON_START == null && (production || seedLegacy));

async function runScript(script, ...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [script, ...args]);
  console.log(stdout.trim());
}

if (pool) {
  await migrate(pool);
  if (seedPenalties) {
    const mode = production ? ['--append-only'] : [];
    await runScript('scripts/seed.mjs', ...mode);
    await runScript('scripts/seed.mjs', '--regulator=pboc', ...mode);
    await runScript('scripts/seed.mjs', '--regulator=safe', ...mode);
  }
  if (seedRegWiki) await runScript('scripts/seed-regwiki.mjs');
  if (process.env.REGWIKI_PRIVATE_SEED_PATH) {
    await runScript('scripts/regwiki-transfer.mjs', 'import', process.env.REGWIKI_PRIVATE_SEED_PATH);
  }
}

const port = Number(process.env.PORT || 4173);
const server = createApp(pool).listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`RegLens listening on port ${port}`);
});

async function shutdown() {
  server.close();
  if (pool) await pool.end();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
