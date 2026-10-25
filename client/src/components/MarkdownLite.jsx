import { Fragment } from 'react';

/**
 * Tiny safe Markdown renderer for AI output: supports ##/### headings, bullet
 * and numbered lists, **bold**, and paragraphs. Builds React elements only —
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

export default function MarkdownLite({ content, className = '' }) {
  const lines = String(content ?? '').split('\n');
  const blocks = [];
  let list = null; // { type: 'ul'|'ol', items: [] }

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

  return <div className={className}>{blocks}</div>;
}
