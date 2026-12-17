import { useState, useMemo, useEffect, useRef, Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FileText, Presentation, Search, Download, Code2, Check, Copy,
  BookOpen, Sparkles
} from 'lucide-react';
import { api } from '../api.js';
import { Spinner, ErrorState, EmptyState } from './ui.jsx';

/* ──────────────────────────────────────────────────────────────────────────
 * Markdown Inline Parsing Helper
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Safely parses inline markdown formatting:
 * **bold**, *italic*, _italic_, `inline code`, and URLs/links.
 * Returns React elements without dangerouslySetInnerHTML.
 */
export function renderInline(text, keyBase = 'inline') {
  if (!text) return null;

  // Split on bold (**text** or __text__), code (`text`), and italic (*text* or _text_)
  const tokens = String(text).split(/(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_)/g);

  return tokens.map((token, i) => {
    const key = `${keyBase}-${i}`;
    if (!token) return null;

    // Bold
    if ((token.startsWith('**') && token.endsWith('**') && token.length > 4) ||
        (token.startsWith('__') && token.endsWith('__') && token.length > 4)) {
      return (
        <strong key={key} className="font-semibold text-slate-900">
          {token.slice(2, -2)}
        </strong>
      );
    }

    // Code
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={key}
          className="rounded border border-slate-200/80 bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] font-medium text-indigo-700"
        >
          {token.slice(1, -1)}
        </code>
      );
    }

    // Italic
    if ((token.startsWith('*') && token.endsWith('*') && token.length > 2) ||
        (token.startsWith('_') && token.endsWith('_') && token.length > 2)) {
      return (
        <em key={key} className="italic text-slate-800">
          {token.slice(1, -1)}
        </em>
      );
    }

    return <Fragment key={key}>{token}</Fragment>;
  });
}

/* ──────────────────────────────────────────────────────────────────────────
 * Code Block Detection & Renderer
 * ────────────────────────────────────────────────────────────────────────── */

function CodeSnippet({ code, language = 'java' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="group relative my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-950 shadow-md">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3.5 py-1.5 text-xs text-slate-400">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-indigo-400">
          <Code2 className="size-3.5" /> {language}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
          title="Copy code snippet"
        >
          {copied ? (
            <>
              <Check className="size-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Check if a group of lines appears to be programming code. */
function isCodeBlockLines(lines) {
  if (lines.length === 0) return false;
  // Patterns common in programming languages (Java, C++, JS, Python)
  const codePatterns = [
    /^\s*(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:class|interface|enum)\s+\w+/,
    /^\s*(?:public\s+|private\s+|protected\s+)?(?:void|int|boolean|double|float|String|char)\s+\w+\s*\(/,
    /^\s*System\.out\.print(?:ln)?\s*\(/,
    /^\s*(?:int|double|float|boolean|String|char)\s+\w+\s*=\s*[^;]+;/,
    /^\s*public\s+static\s+void\s+main\s*\(/,
    /^\s*package\s+[\w.]+;/,
    /^\s*import\s+[\w.]+;/,
    /^\s*#(?:include|define)/,
    /^\s*(?:for|while|if)\s*\(.+\)\s*\{?$/,
    /^\s*(?:return|break|continue);?$/,
    /^\s*[\w\s]+\s*\{\s*$/,
    /^\s*\}\s*$/,
    /^\s*\/\/\s*.*$/,
  ];

  let matches = 0;
  for (const line of lines) {
    if (codePatterns.some((pattern) => pattern.test(line))) {
      matches++;
    }
  }

  // If at least 2 lines or >40% of non-empty lines match code patterns
  const nonEmpty = lines.filter((l) => l.trim().length > 0).length;
  return nonEmpty >= 2 && matches >= Math.max(2, Math.floor(nonEmpty * 0.45));
}

/* ──────────────────────────────────────────────────────────────────────────
 * Markdown Block Parser & Structural Renderer
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Structural markdown parser: parses headings, lists, code blocks, tables,
 * page markers, and paragraphs into React elements.
 */
export function renderMarkdownBlocks(markdownText, keyPrefix = 'block') {
  if (!markdownText) return null;

  const rawLines = String(markdownText).split('\n');
  const blocks = [];
  let currentList = null; // { type: 'ul' | 'ol', items: [] }
  let currentTable = null; // { headers: [], rows: [] }
  let currentFencedCode = null; // { lang: '', lines: [] }
  let currentPotentialCode = []; // buffer for auto-detecting unfenced code blocks

  const flushList = () => {
    if (currentList) {
      const ListTag = currentList.type;
      const listIdx = blocks.length;
      blocks.push(
        <ListTag
          key={`${keyPrefix}-list-${listIdx}`}
          className={`my-3 space-y-1.5 pl-5 text-sm leading-relaxed text-slate-700 ${
            currentList.type === 'ul'
              ? 'list-disc marker:text-indigo-400'
              : 'list-decimal marker:font-semibold marker:text-indigo-500'
          }`}
        >
          {currentList.items.map((item, itemIdx) => (
            <li key={`${keyPrefix}-li-${listIdx}-${itemIdx}`}>
              {renderInline(item, `${keyPrefix}-li-in-${listIdx}-${itemIdx}`)}
            </li>
          ))}
        </ListTag>
      );
      currentList = null;
    }
  };

  const flushTable = () => {
    if (currentTable) {
      const tableIdx = blocks.length;
      blocks.push(
        <div key={`${keyPrefix}-table-${tableIdx}`} className="my-4 overflow-x-auto rounded-xl border border-slate-200 shadow-xs">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            {currentTable.headers.length > 0 && (
              <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-700">
                <tr>
                  {currentTable.headers.map((h, hIdx) => (
                    <th key={hIdx} className="px-4 py-2.5 font-semibold">
                      {renderInline(h, `${keyPrefix}-th-${tableIdx}-${hIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-slate-100 bg-white">
              {currentTable.rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50/50 transition-colors">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-4 py-2 text-slate-700">
                      {renderInline(cell, `${keyPrefix}-td-${tableIdx}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      currentTable = null;
    }
  };

  const flushPotentialCode = () => {
    if (currentPotentialCode.length > 0) {
      if (isCodeBlockLines(currentPotentialCode)) {
        blocks.push(
          <CodeSnippet
            key={`${keyPrefix}-code-${blocks.length}`}
            code={currentPotentialCode.join('\n')}
            language="java"
          />
        );
      } else {
        // Render as normal paragraph lines
        currentPotentialCode.forEach((line, i) => {
          if (line.trim()) {
            blocks.push(
              <p key={`${keyPrefix}-p-${blocks.length}-${i}`} className="my-2 text-sm leading-relaxed text-slate-700">
                {renderInline(line, `${keyPrefix}-pin-${blocks.length}-${i}`)}
              </p>
            );
          }
        });
      }
      currentPotentialCode = [];
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // 1. Fenced Code Block delimiter
    if (trimmed.startsWith('```')) {
      flushList();
      flushTable();
      flushPotentialCode();
      if (currentFencedCode) {
        // Closing fence
        blocks.push(
          <CodeSnippet
            key={`${keyPrefix}-fenced-${blocks.length}`}
            code={currentFencedCode.lines.join('\n')}
            language={currentFencedCode.lang || 'code'}
          />
        );
        currentFencedCode = null;
      } else {
        // Opening fence
        const lang = trimmed.slice(3).trim() || 'code';
        currentFencedCode = { lang, lines: [] };
      }
      continue;
    }

    if (currentFencedCode) {
      currentFencedCode.lines.push(line);
      continue;
    }

    // 2. Internal page marker: <!-- page:N -->
    // Never render as literal HTML comment
    const pageMatch = trimmed.match(/^<!-- page:(\d+) -->$/);
    if (pageMatch) {
      flushList();
      flushTable();
      flushPotentialCode();
      const pageNum = pageMatch[1];
      blocks.push(
        <div key={`${keyPrefix}-page-${pageNum}-${blocks.length}`} id={`page-${pageNum}`} className="my-6 flex items-center gap-3">
          <div className="h-px flex-1 bg-slate-200" />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-500 shadow-xs">
            <FileText className="size-3 text-indigo-500" /> Page {pageNum}
          </span>
          <div className="h-px flex-1 bg-slate-200" />
        </div>
      );
      continue;
    }

    // 3. Table Rows (| col1 | col2 |)
    const tableRowMatch = trimmed.match(/^\|(.+)\|$/);
    if (tableRowMatch) {
      flushList();
      flushPotentialCode();
      const cells = tableRowMatch[1].split('|').map((c) => c.trim());
      // Check if this is the separator row | --- | --- |
      if (cells.every((c) => /^:?-+:?$/.test(c))) {
        // Separator row: currentTable.headers are already recorded
        continue;
      }
      if (!currentTable) {
        currentTable = { headers: cells, rows: [] };
      } else {
        currentTable.rows.push(cells);
      }
      continue;
    } else if (currentTable) {
      flushTable();
    }

    // 4. Bulleted List Items (- , * , + , • , ▪ , ◦ , ‣)
    const bulletMatch = line.match(/^\s*(?:[-*+]|[•▪◦‣·])\s+(.*)$/);
    if (bulletMatch) {
      flushTable();
      flushPotentialCode();
      if (!currentList || currentList.type !== 'ul') {
        flushList();
        currentList = { type: 'ul', items: [] };
      }
      currentList.items.push(bulletMatch[1]);
      continue;
    }

    // 5. Numbered List Items (1. , 1) )
    const numberedMatch = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numberedMatch) {
      flushTable();
      flushPotentialCode();
      if (!currentList || currentList.type !== 'ol') {
        flushList();
        currentList = { type: 'ol', items: [] };
      }
      currentList.items.push(numberedMatch[1]);
      continue;
    }

    // Non-list line: flush active list
    if (currentList) {
      flushList();
    }

    // 6. Blank / Empty lines
    if (!trimmed) {
      flushPotentialCode();
      continue;
    }

    // 7. Headings (#, ##, ###, ####)
    if (trimmed.startsWith('#')) {
      flushPotentialCode();
      const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const text = headingMatch[2];
        const hKey = `${keyPrefix}-h-${blocks.length}`;

        if (level === 1) {
          blocks.push(
            <h1 key={hKey} className="mt-6 mb-3 text-xl font-bold tracking-tight text-slate-900 border-b border-slate-100 pb-2">
              {renderInline(text, `${hKey}-in`)}
            </h1>
          );
        } else if (level === 2) {
          blocks.push(
            <h2 key={hKey} className="mt-5 mb-2.5 text-lg font-bold tracking-tight text-slate-900">
              {renderInline(text, `${hKey}-in`)}
            </h2>
          );
        } else if (level === 3) {
          blocks.push(
            <h3 key={hKey} className="mt-4 mb-2 text-base font-semibold text-slate-800">
              {renderInline(text, `${hKey}-in`)}
            </h3>
          );
        } else {
          blocks.push(
            <h4 key={hKey} className="mt-3 mb-1.5 text-sm font-semibold text-slate-800">
              {renderInline(text, `${hKey}-in`)}
            </h4>
          );
        }
        continue;
      }
    }

    // 8. Accumulate lines that might be code or paragraph
    currentPotentialCode.push(line);
  }

  // Final flushes
  if (currentFencedCode) {
    blocks.push(
      <CodeSnippet
        key={`${keyPrefix}-fenced-final`}
        code={currentFencedCode.lines.join('\n')}
        language={currentFencedCode.lang || 'code'}
      />
    );
  }
  flushList();
  flushTable();
  flushPotentialCode();

  return blocks;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Presentation Slide Parser
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Parses markdown generated from PPTX into structured slide objects.
 * Slide boundaries are designated by `<!-- page:N -->` and `## Slide N: Title`.
 */
export function parseSlides(markdown) {
  if (!markdown) return [];
  const lines = String(markdown).split('\n');
  const slides = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pageMatch = line.match(/^<!-- page:(\d+) -->$/);
    const slideHeadingMatch = line.match(/^## Slide (\d+)(?::\s*(.*))?$/);

    if (pageMatch) {
      const slideNum = Number(pageMatch[1]);
      if (current && current.slideNumber === slideNum) {
        // Redundant marker for the same slide — ignore
        continue;
      }
      if (current) slides.push(current);
      current = {
        slideNumber: slideNum,
        title: '',
        lines: [],
      };
      continue;
    }

    if (slideHeadingMatch) {
      const slideNum = Number(slideHeadingMatch[1]);
      const title = (slideHeadingMatch[2] ?? '').trim();
      if (!current) {
        current = {
          slideNumber: slideNum,
          title: title,
          lines: [],
        };
      } else {
        if (!current.slideNumber) current.slideNumber = slideNum;
        if (!current.title && title) current.title = title;
      }
      continue;
    }

    if (current) {
      // Ignore redundant or stray page markers if encountered inside lines
      if (/^<!-- page:\d+ -->$/.test(line.trim())) continue;
      current.lines.push(line);
    } else if (line.trim()) {
      // Preamble before any slide marker
      current = {
        slideNumber: 1,
        title: '',
        lines: [line],
      };
    }
  }

  if (current) slides.push(current);

  return slides.map((s, index) => {
    const rawBody = s.lines.join('\n').trim();
    return {
      slideNumber: s.slideNumber || index + 1,
      title: s.title || (rawBody.length === 0 ? `Slide ${s.slideNumber || index + 1}` : ''),
      body: rawBody,
    };
  });
}

/* ──────────────────────────────────────────────────────────────────────────
 * PowerPoint Slide Presentation View
 * ────────────────────────────────────────────────────────────────────────── */

function SlideCard({ slide, isCurrentJump }) {
  const isTitleSlideOnly = !slide.body && slide.title;
  const cardRef = useRef(null);

  return (
    <article
      ref={cardRef}
      id={`page-${slide.slideNumber}`}
      data-page={slide.slideNumber}
      className={`group relative rounded-2xl border transition-all duration-200 ${
        isCurrentJump
          ? 'border-indigo-400 bg-indigo-50/20 shadow-md ring-2 ring-indigo-300'
          : 'border-slate-200 bg-white shadow-xs hover:border-slate-300 hover:shadow-sm'
      }`}
    >
      {/* Slide Header Banner */}
      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/60 px-5 py-3">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200/80 bg-indigo-50 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-indigo-700">
            <Presentation className="size-3.5" /> Slide {slide.slideNumber}
          </span>
          {slide.title && (
            <h3 className="text-sm font-bold tracking-tight text-slate-900 md:text-base">
              {slide.title}
            </h3>
          )}
        </div>
        <a
          href={`#page-${slide.slideNumber}`}
          className="text-xs font-medium text-slate-400 opacity-0 transition-opacity hover:text-slate-600 group-hover:opacity-100"
          title={`Anchor link to slide ${slide.slideNumber}`}
        >
          #{slide.slideNumber}
        </a>
      </div>

      {/* Slide Body */}
      <div className="p-5 md:p-6">
        {isTitleSlideOnly ? (
          <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50/70 via-white to-purple-50/40 p-8 text-center">
            <div className="mx-auto mb-2 flex size-10 items-center justify-center rounded-full bg-indigo-100 text-indigo-600">
              <BookOpen className="size-5" />
            </div>
            <h4 className="text-lg font-bold text-slate-900 md:text-xl">{slide.title}</h4>
            <p className="mt-1 text-xs text-slate-500">Unit / Topic Divider Slide</p>
          </div>
        ) : (
          <div className="slide-content text-slate-700">
            {renderMarkdownBlocks(slide.body, `slide-${slide.slideNumber}`)}
          </div>
        )}
      </div>
    </article>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * Main DocumentRenderer Component
 * ────────────────────────────────────────────────────────────────────────── */

export default function DocumentRenderer({ document: doc, jumpTo }) {
  const documentId = doc.id;
  const fileExt = doc.fileExt;
  const isPresentation = fileExt === 'pptx' || fileExt === 'ppt';

  // Fetch document text and canonical markdown
  const textQuery = useQuery({
    queryKey: ['document-text', documentId],
    queryFn: () => api.get(`/documents/${documentId}/text`),
  });

  const [searchFilter, setSearchFilter] = useState('');
  const [activeSlideJump, setActiveSlideJump] = useState(null);

  // Construct Markdown representation
  const markdownContent = useMemo(() => {
    if (!textQuery.data) return '';
    if (textQuery.data.markdown) return textQuery.data.markdown;
    if (textQuery.data.chunks?.length) {
      return textQuery.data.chunks.map((c) => c.content).join('\n\n');
    }
    return '';
  }, [textQuery.data]);

  // Parse slides if this is a presentation or contains slide headers
  const slides = useMemo(() => {
    if (!markdownContent) return [];
    if (isPresentation || /## Slide \d+/.test(markdownContent)) {
      return parseSlides(markdownContent);
    }
    return [];
  }, [markdownContent, isPresentation]);

  // Filter slides by search term
  const filteredSlides = useMemo(() => {
    if (!searchFilter.trim()) return slides;
    const q = searchFilter.toLowerCase();
    return slides.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.body.toLowerCase().includes(q) ||
        String(s.slideNumber) === q
    );
  }, [slides, searchFilter]);

  // Handle jump to page/slide event (e.g. from AI Tutor citations)
  useEffect(() => {
    const handleJump = (e) => {
      const page = e.detail;
      if (!page) return;
      setActiveSlideJump(page);
      const element = document.getElementById(`page-${page}`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
    window.addEventListener('sf:jump-page', handleJump);
    return () => window.removeEventListener('sf:jump-page', handleJump);
  }, []);

  // Citation jump handed down by the document page; waits until the content
  // (and so the #page-N anchor) has rendered.
  useEffect(() => {
    const page = Number(jumpTo?.page);
    if (!page || !markdownContent) return;
    setActiveSlideJump(page);
    const frame = requestAnimationFrame(() => {
      document.getElementById(`page-${page}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTo, markdownContent]);

  const scrollToSlide = (slideNum) => {
    setActiveSlideJump(slideNum);
    const element = document.getElementById(`page-${slideNum}`);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (textQuery.status === 'pending') {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner label="Loading document content…" />
      </div>
    );
  }

  if (textQuery.status === 'error') {
    return (
      <div className="p-6">
        <ErrorState error={textQuery.error} onRetry={textQuery.refetch} />
      </div>
    );
  }

  if (!markdownContent && !textQuery.data?.chunks?.length) {
    return (
      <div className="p-8">
        <EmptyState
          icon={FileText}
          title="No extracted text available"
          description="Document content will appear here once processing completes."
        />
      </div>
    );
  }

  const downloadUrl = `/api/documents/${doc.id}/file`;

  return (
    <div className="flex flex-col">
      {/* Top Action & Navigation Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg bg-orange-50 text-orange-600">
            {isPresentation ? <Presentation className="size-5" /> : <FileText className="size-5" />}
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-900 md:text-base">
              {doc.title}
            </h2>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="uppercase font-medium text-slate-600">{fileExt}</span>
              {slides.length > 0 && (
                <>
                  <span>•</span>
                  <span>{slides.length} slides extracted</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Slide Search Filter */}
          {slides.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Search slides…"
                className="h-8 w-36 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs text-slate-700 placeholder-slate-400 focus:w-48 focus:border-indigo-500 focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500 transition-all"
              />
              {searchFilter && (
                <button
                  type="button"
                  onClick={() => setSearchFilter('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>
          )}

          {/* Quick Slide Jumper Dropdown */}
          {slides.length > 0 && (
            <select
              aria-label="Jump to slide"
              value={activeSlideJump || ''}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (val) scrollToSlide(val);
              }}
              className="h-8 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-hidden"
            >
              <option value="">Jump to slide…</option>
              {slides.map((s) => (
                <option key={s.slideNumber} value={s.slideNumber}>
                  Slide {s.slideNumber}: {s.title ? s.title.slice(0, 32) + (s.title.length > 32 ? '…' : '') : '(Untitled)'}
                </option>
              ))}
            </select>
          )}

          {/* Download Original File Button */}
          <a
            href={downloadUrl}
            download
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 hover:text-slate-900 transition"
          >
            <Download className="size-3.5 text-slate-500" />
            <span>Download Original</span>
          </a>
        </div>
      </div>

      {/* Helpful Extraction Notice for Presentations */}
      {isPresentation && (
        <div className="border-b border-indigo-100/60 bg-indigo-50/40 px-5 py-2 text-xs text-indigo-900/80 flex items-center justify-between">
          <p className="flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-indigo-500 shrink-0" />
            <span>Structured slide text extracted for fast study and AI features. Diagrams, images, and animations remain in the original file download.</span>
          </p>
          {searchFilter && (
            <span className="font-medium text-indigo-700 shrink-0">
              Showing {filteredSlides.length} of {slides.length} slides
            </span>
          )}
        </div>
      )}

      {/* Document Content Area */}
      <div className="max-h-[calc(100vh-340px)] min-h-[480px] overflow-y-auto bg-slate-50/50 p-5 md:p-7">
        {slides.length > 0 ? (
          /* PowerPoint Slide Presentation Mode */
          <div className="mx-auto max-w-4xl space-y-6">
            {filteredSlides.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
                <Search className="mx-auto mb-2 size-8 text-slate-400" />
                <p className="text-sm font-medium">No slides matched “{searchFilter}”</p>
                <button
                  type="button"
                  onClick={() => setSearchFilter('')}
                  className="mt-2 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                >
                  Clear search filter
                </button>
              </div>
            ) : (
              filteredSlides.map((slide) => (
                <SlideCard
                  key={slide.slideNumber}
                  slide={slide}
                  isCurrentJump={activeSlideJump === slide.slideNumber}
                />
              ))
            )}
          </div>
        ) : (
          /* Continuous Document Mode (DOCX, TXT, MD, etc.) */
          <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xs md:p-8">
            <div className="document-prose">
              {renderMarkdownBlocks(markdownContent, 'doc')}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
//
