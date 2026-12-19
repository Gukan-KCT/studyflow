import { Fragment, memo, useMemo } from 'react';

/**
 * Tiny safe Markdown renderer for AI output: supports ##/### headings, bullet
 * and numbered lists, **bold**, tables, ``` fenced code blocks and paragraphs. Builds React elements only —
 * no dangerouslySetInnerHTML, so model output can never inject HTML.
 */
function renderInline(text, keyBase) {
  // split on **bold** and `code`
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    const key = `${keyBase}-${i}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={key} className="rounded bg-slate-100 px-1 py-0.5 text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={key}>{part}</Fragment>;
  });
}

function parseMarkdownBlocks(content) {
  const lines = String(content ?? '').split('\n');
  const blocks = [];
  let list = null; // { type: 'ul'|'ol', items: [] }

  let table = null; // {rows: [[cells]]}
  let code = null; // { lang, lines: [] } while inside a ``` fence

  const flushCode = () => {
    if (!code) return;
    blocks.push(
      <div key={`code-${blocks.length}`} className="my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
        {code.lang && (
          <div className="border-b border-slate-800 px-3 py-1 font-mono text-[11px] uppercase tracking-wide text-slate-400">{code.lang}</div>
        )}
        <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
          <code>{code.lines.join('\n')}</code>
        </pre>
      </div>
    );
    code = null;
  };

  const flushTable = () => {
    if (table && table.rows.length) {
      const [head, ...body] = table.rows;
      blocks.push(
        <div key={`tbl-${blocks.length}`} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            {head && (
              <thead>
                <tr>
                  {head.map((cell, i) => (
                    <th key={i} className="border border-slate-200 bg-slate-50 px-3 py-1.5 text-left font-semibold text-slate-800">
                      {renderInline(cell, `th-${blocks.length}-${i}`)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci} className="border border-slate-200 px-3 py-1.5 align-top text-slate-700">
                      {renderInline(cell, `td-${blocks.length}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    table = null;
  };

  const flushList = () => {
    if (list) {
      const ListTag = list.type;
      blocks.push(
        <ListTag key={`list-${blocks.length}`} className={`my-2 space-y-1 pl-5 ${list.type === 'ul' ? 'list-disc' : 'list-decimal'}`}>
          {list.items.map((item, i) => (
            <li key={i} className="text-sm leading-relaxed text-slate-700">{renderInline(item, `li-${blocks.length}-${i}`)}</li>
          ))}
        </ListTag>
      );
      list = null;
    }
  };

  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    const fence = line.match(/^\s*```\s*([\w+#.-]*)\s*$/);
    if (code) {
      if (fence) flushCode();
      else code.lines.push(raw);
      return;
    }
    if (fence) {
      flushTable();
      flushList();
      code = { lang: fence[1], lines: [] };
      return;
    }
    // Markdown pipe-table rows: | a | b |  (separator |---| skipped)
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return; // header separator
      if (!table) table = { rows: [] };
      table.rows.push(cells);
      return;
    }
    flushTable();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet) {
      if (!list || list.type !== 'ul') {
        flushList();
        list = { type: 'ul', items: [] };
      }
      list.items.push(bullet[1]);
      return;
    }
    if (numbered) {
      if (!list || list.type !== 'ol') {
        flushList();
        list = { type: 'ol', items: [] };
      }
      list.items.push(numbered[1]);
      return;
    }
    flushList();
    if (!line.trim()) return;
    if (line.startsWith('### ')) {
      blocks.push(
        <h4 key={idx} className="mt-4 text-sm font-semibold text-slate-900">{renderInline(line.slice(4), `h4-${idx}`)}</h4>
      );
    } else if (line.startsWith('## ')) {
      blocks.push(
        <h3 key={idx} className="mt-5 border-b border-slate-100 pb-1 text-base font-semibold text-slate-900">
          {renderInline(line.slice(3), `h3-${idx}`)}
        </h3>
      );
    } else if (line.startsWith('# ')) {
      blocks.push(
        <h2 key={idx} className="mt-5 text-lg font-bold text-slate-900">{renderInline(line.slice(2), `h2-${idx}`)}</h2>
      );
    } else {
      blocks.push(
        <p key={idx} className="my-2 text-sm leading-relaxed text-slate-700">{renderInline(line, `p-${idx}`)}</p>
      );
    }
  });
  flushList();
  flushTable();
  flushCode(); // an unclosed fence (e.g. while streaming) still renders as code

  return blocks;
}

const MarkdownLite = memo(function MarkdownLite({ content, className = '' }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return <div className={className}>{blocks}</div>;
});

export default MarkdownLite;
//
