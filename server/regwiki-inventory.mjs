import { parseUpload } from './regwiki-parser.mjs';
import { qaAgency, qaCollection, reportingDirectoryById } from '../reporting-directories.mjs';

const compact = text => text.normalize('NFKC').replace(/\s/g, '').toLowerCase();

// Only route unqualified totals. A filter such as "新增" or "按月报送" changes the count.
function inventorySubject(question) {
  const text = compact(question).replace(/^(请问|请帮我统计一下|请统计|帮我统计|统计一下)/, '').replace(/[?。！!]+$/, '');
  const match = text.match(/^(.*?)(?:一共|总共|合计|共有|共|总计)?(?:有|包含|包括|涉及)?(?:多少|几)[张个份]?(?:报表|数据表|采集表|表)$/)
    || text.match(/^(.*?)(?:报表|数据表|采集表|表)(?:总数|数量|总量)(?:是|为|有)?(?:多少|几张)?$/);
  return match?.[1].replace(/的$/, '').replace(/(?:正式版|版本|版)$/, '');
}

export async function inventoryAnswer(pool, nodes, input) {
  const subject = inventorySubject(input.question);
  if (subject === undefined) return null;
  const scoped = input.documentId || input.documentIds.length === 1;
  if (!subject && !scoped) return null;
  const candidates = nodes.filter(node => {
    if (!node.import_id || !/\.xlsx$/i.test(node.filename) || !qaCollection(node)) return false;
    const title = compact(node.title);
    const directory = reportingDirectoryById.get(node.data.reporting_directory);
    const named = subject && subject.length >= 2 && title.startsWith(subject)
      && !(/[0-9]$/.test(subject) && /^[.0-9]/.test(title.slice(subject.length)));
    if (subject && !named && compact(directory?.title || '') !== subject) return false;
    return scoped || /表清单|表目录|报表列表|表一览/.test(title) || node.has_inventory;
  });
  // Never silently choose a version or add different versions together.
  if (candidates.length !== 1) return null;
  const [node] = candidates;
  const { rows: [file] } = await pool.query(`SELECT i.source FROM regwiki_imports i
    JOIN reg_knowledge_nodes n ON n.id = i.draft_id
    WHERE i.id = $1 AND n.id = $2 AND i.status = 'succeeded' AND n.publication_status = 'published'`, [node.import_id, node.id]);
  if (!file) return null;
  let stats;
  try { stats = await parseUpload(file.source, 'xlsx', { inventory: true }, input.signal); }
  catch { return null; }
  if (!stats.total) return null;
  const { sheet, first, last, column, rows, total, groups } = stats;
  const breakdown = Object.entries(groups).map(([label, value]) => label + ' ' + value + ' 张').join('、');
  const text = `《${sheet}》共列出 ${total} 张表。按第 ${first}–${last} 行的“${column}”去重统计，共 ${rows} 条有效记录。`;
  const excerpt = text + (breakdown ? '\n按主题统计：' + breakdown + '。' : '');
  const source = { id: 'S1', documentId: node.id, title: node.title, kind: node.kind, origin: 'inventory',
    regulator: qaAgency(node), collection: qaCollection(node), excerpt, wikiUrl: '/regwiki/viewer?id=' + encodeURIComponent(node.id) };
  return { status: input.retrievalOnly ? 'sources_only' : 'answered', ranking: 'inventory', sources: [source],
    claims: input.retrievalOnly ? [] : [{ text: excerpt, citations: [{ id: source.id, quote: text }] }] };
}
