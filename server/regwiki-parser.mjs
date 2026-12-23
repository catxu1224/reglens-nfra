import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const parserPath = fileURLToPath(new URL('../scripts/regwiki_parse.py', import.meta.url));

export function parseUpload(file, format, options, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.REGWIKI_PYTHON || 'python3', ['-I', parserPath, `.${format}`, ...(options ? [JSON.stringify(options)] : [])], {
      stdio: ['pipe', 'pipe', 'ignore'], signal,
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > (options?.structure || options?.continuous ? 14 : 2) * 1024 * 1024) child.kill('SIGKILL');
    });
    child.stdin.on('error', () => {});
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('服务器无法启动文件解析器。'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('解析未完成，请缩小文件后重试。'));
      try {
        const parsed = JSON.parse(output);
        if (parsed.error) return reject(new Error(parsed.error));
        resolve(parsed);
      } catch {
        reject(new Error('文件解析结果不可读。'));
      }
    });
    child.stdin.end(file);
  });
}

export async function indexRegWikiImport(pool, id) {
  const { rows: [file] } = await pool.query(
    "SELECT filename, source, search_text FROM regwiki_imports WHERE id = $1 AND status = 'succeeded'", [id]);
  if (!file) return '';
  if (file.search_text !== null) return file.search_text;
  const format = file.filename.split('.').at(-1).toLowerCase();
  if (!['xlsx', 'docx', 'pdf', 'txt'].includes(format)) return '';
  const { text } = await parseUpload(file.source, format, { search: true });
  const indexed = typeof text === 'string' ? text.replace(/\x00/g, '') : '';
  await pool.query('UPDATE regwiki_imports SET search_text = $2 WHERE id = $1 AND search_text IS NULL', [id, indexed]);
  return indexed;
}
