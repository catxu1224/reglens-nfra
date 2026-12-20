import { seedKnowledge } from '../server/knowledge.mjs';
import { createPool, migrate } from '../server/db.mjs';
import { checkCorpus, hasRegWikiCorpus, seedCorpus } from '../server/regwiki-corpus.mjs';

if (process.argv.includes('--check')) {
  console.log(JSON.stringify(await checkCorpus()));
} else {
  const pool = createPool();
  if (!pool) throw new Error('Set DATABASE_URL before importing the corpus.');
  try {
    await migrate(pool);
    await seedKnowledge(pool);
    console.log(JSON.stringify(hasRegWikiCorpus ? await seedCorpus(pool) : { corpus: 'not configured', documents: 0 }));
  } finally {
    await pool.end();
  }
}
