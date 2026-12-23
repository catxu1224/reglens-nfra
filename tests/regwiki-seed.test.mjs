import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { createKnowledge, seedKnowledge } from '../server/knowledge.mjs';
import { hasRegWikiCorpus, seedCorpus } from '../server/regwiki-corpus.mjs';

test('private regulation seed restores the complete document catalog and preserves existing records on replay',
  { skip: !hasRegWikiCorpus && 'Private corpus not mounted' }, async () => {
    const db = new PGlite();
    const pool = { query: (...args) => db.query(...args), connect: async () => ({ query: pool.query, release() {} }) };
    try {
      for (const file of ['003_create_reg_knowledge.sql','005_regwiki_editorial.sql','007_regwiki_corpus.sql']) {
        await db.exec(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
      }
      const expected = (await createKnowledge(null).catalog()).nodes.filter(n => n.kind === 'document');
      await seedKnowledge(pool);
      const first = await seedCorpus(pool);
      assert.equal(first.unchanged, false);
      const { rows } = await db.query(`SELECT n.id, n.title, t.node_id IS NOT NULL AS has_body
        FROM reg_knowledge_nodes n LEFT JOIN regwiki_corpus_text t ON n.id=t.node_id
        WHERE n.kind='document' AND n.publication_status='published'`);
      assert.deepEqual(new Map(rows.map(n => [n.id,n.title])), new Map(expected.map(n => [n.id,n.title])));
      assert.equal(rows.filter(n => n.has_body).length, first.documents);
      await db.query("UPDATE reg_knowledge_nodes SET title='线上编辑' WHERE id=$1", [rows[0].id]);
      await seedKnowledge(pool);
      assert.equal((await seedCorpus(pool)).unchanged, true);
      assert.equal((await db.query('SELECT title FROM reg_knowledge_nodes WHERE id=$1', [rows[0].id])).rows[0].title, '线上编辑');
      console.log({ documents: rows.length, corpus: first.documents });
    } finally {
      await db.close();
    }
  });
