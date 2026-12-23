// Reflow individual pages first, then join adjacent blocks within the same document.
const structure = /^(?:第[〇零一二三四五六七八九十百千万\d]+[编章节条款项]|[一二三四五六七八九十百]+[、．.]|[（(][一二三四五六七八九十百\d]+[）)]|\d{1,3}(?:[、）)]|[.．](?!\d)|(?:\.\d+)+\s)|(?:问|答|问题|答复|回答|解答|附件|附表|注|说明)\s*[一二三四五六七八九十\d]*\s*[:：]|[●◆■•])/;
const heading = /^(?:第[〇零一二三四五六七八九十百千万\d]+[编章节]|\d+--|\d+(?:\.\d+)*\s+《|[（(]?[\u4e00-\u9fff]{1,20}〔\d{4}〕\s*\d+\s*号[）)]?$|[〇○零一二三四五六七八九十\d ]+年.{1,5}月.{1,5}日$)/;
const columns = /\t|\S[ 　]{2,}\S|[│┃|]|^(?:[-_=]{3,}|\d+\s+\d+\s+\d+)/;
const end = /[。！？：!?:][”’」』）)]*$/;
const width = line => line.replace(/[^\x00-\x7f]/g, 'xx').length;

export function reflowPdf(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const lengths = lines.map(s => width(s.trim())).filter(n => n > 0).sort((a,b) => a-b);
  const typical = lengths[Math.floor(lengths.length * .85)] || 0;
  const out = [];
  let prev = '';
  for (const raw of lines) {
    const line = raw.trim();
    const boundary = !prev || !line || end.test(prev) || structure.test(line) || heading.test(line)
      || heading.test(prev) || columns.test(raw) || columns.test(prev) || /^(?:　{2}| {4})/.test(raw);
    const wrap = /[，、,（(《“]$/.test(prev) || /^[，。？！；、）》”]/.test(line)
      || width(prev) >= Math.max(24, typical * .76);
    if (!boundary && wrap) {
      const space = /[a-zA-Z0-9]$/.test(prev) && /^[a-zA-Z]/.test(line) && !/https?:\/\/\S+$/.test(prev);
      out[out.length - 1] += (space ? ' ' : '') + line;
    } else {
      out.push(columns.test(raw) ? raw : line);
    }
    prev = line;
  }
  return out.join('\n');
}

export function pdfArticle(pages, prefix, escape) {
  if (!pages?.length) return '';
  // Inline spans keep old citation targets without creating visual page breaks.
  return `<div class="pdf-article">${pages.map(({page, text}) =>
    `<span id="${prefix}${Number(page)}" data-pdf-page="${Number(page)}">${escape(text || '')}</span>`
  ).join('')}</div>`;
}

export function flowingPages(pages) {
  // Covers and contents can precede printed page 1. Require a consistent
  // sequence before treating an offset as a running header.
  const headers = pages.map(({text}) => text.trim().split(/\r?\n/, 1)[0].trim());
  const start = headers.indexOf('1');
  const offset = start > 0 && pages.length - start >= 3
    && headers.slice(start).every((header,i) => header === String(i + 1)) ? start : 0;
  let previous = '';
  return pages.map(({page, text}, index) => {
    const lines = text.trim().split(/\r?\n/);
    const marker = new RegExp(`^(?:[-—–]\\s*)?(?:第\\s*)?${Number(page)}(?:\\s*页)?(?:\\s*[-—–])?$`);
    if (offset && index >= offset) lines.shift();
    else if (marker.test(lines.at(-1).trim())) lines.pop();
    else if (marker.test(lines[0].trim())) lines.shift();
    const flow = reflowPdf(lines.join('\n')).trim();
    if (!flow) return '';
    const first = flow.split('\n',1)[0];
    const separate = end.test(previous) || structure.test(first) || heading.test(first)
      || heading.test(previous) || columns.test(first) || columns.test(previous);
    const space = /[a-zA-Z0-9]$/.test(previous) && /^[a-zA-Z]/.test(first);
    const separator = !previous ? '' : separate ? '\n' : space ? ' ' : '';
    previous = flow.slice(flow.lastIndexOf('\n') + 1);
    return separator + flow;
  });
}

export function enablePdfReading(root, selector, anchor, { showToggle = true } = {}) {
  const blocks = Array.from(root.querySelectorAll(selector), element => {
    const parts = element.matches('.pdf-article') ? [...element.children] : [element];
    const originals = parts.map(part => part.textContent);
    const flowing = parts[0] === element ? [reflowPdf(originals[0])]
      : flowingPages(parts.map((part,i) => ({page:part.dataset.pdfPage, text:originals[i]})));
    return { element, parts, originals, flowing };
  });
  if (!blocks.length) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pdf-layout-toggle';
  let originalMode = false;
  function render() {
    for (const { element, parts, originals, flowing } of blocks) {
      element.classList.toggle('pdf-flow', !originalMode);
      parts.forEach((part,i) => {
        part.textContent = originalMode ? (i ? '\n' : '') + originals[i] : flowing[i];
      });
    }
    button.textContent = originalMode ? '恢复网页排版' : '查看原始换行';
  }
  button.onclick = () => { originalMode = !originalMode; render(); };
  if (showToggle && blocks.some(b => b.originals.join('\n') !== b.flowing.join(''))) {
    if (anchor) anchor.after(button);
    else blocks[0].element.before(button);
  }
  render();
}
