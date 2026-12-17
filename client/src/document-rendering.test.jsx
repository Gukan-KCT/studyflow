import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import DocumentRenderer, {
  parseSlides,
  renderInline,
  renderMarkdownBlocks,
} from './components/DocumentRenderer.jsx';

function renderWithQuery(ui, queryData = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  for (const [key, data] of Object.entries(queryData)) {
    queryClient.setQueryData(JSON.parse(key), data);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('parseSlides — PowerPoint presentation structure parser', () => {
  it('parses PPTX markdown into distinct slides with numbers, titles, and bodies', () => {
    const rawMarkdown = `<!-- page:1 -->

## Slide 1: 24CSI025-OBJECT ORIENTED PROGRAMMING

PREPARED BY
MS.P.ANITHA
AP/CSE

<!-- page:2 -->

## Slide 2: UNIT II

<!-- page:3 -->

## Slide 3: UNIT II- OBJECT-ORIENTED PROGRAMMING

Types of Inheritance – 'super' keyword

<!-- page:12 -->

## Slide 12: EXAMPLE

class Student {
private int a = 10;
void display() {
System.out.println(a);
}}`;

    const slides = parseSlides(rawMarkdown);
    expect(slides).toHaveLength(4);

    expect(slides[0]).toEqual({
      slideNumber: 1,
      title: '24CSI025-OBJECT ORIENTED PROGRAMMING',
      body: 'PREPARED BY\nMS.P.ANITHA\nAP/CSE',
    });

    expect(slides[1]).toEqual({
      slideNumber: 2,
      title: 'UNIT II',
      body: '',
    });

    expect(slides[2].slideNumber).toBe(3);
    expect(slides[2].title).toBe('UNIT II- OBJECT-ORIENTED PROGRAMMING');
    expect(slides[2].body).toContain("Types of Inheritance – 'super' keyword");

    expect(slides[3].slideNumber).toBe(12);
    expect(slides[3].title).toBe('EXAMPLE');
    expect(slides[3].body).toContain('class Student {');
  });

  it('strips redundant internal page comments from slide bodies without losing legitimate content', () => {
    const raw = `<!-- page:1 -->
## Slide 1: Welcome
<!-- page:1 -->
Line 1
Line 2`;
    const slides = parseSlides(raw);
    expect(slides).toHaveLength(1);
    expect(slides[0].body).not.toContain('<!-- page:1 -->');
    expect(slides[0].body).toContain('Line 1');
    expect(slides[0].body).toContain('Line 2');
  });

  it('preserves legitimate slide headings and numbering in strict sequential order', () => {
    const raw = `<!-- page:1 -->
## Slide 1: Intro
Content 1
<!-- page:2 -->
## Slide 2: Next
Content 2
<!-- page:3 -->
## Slide 3: Conclusion
Content 3`;
    const slides = parseSlides(raw);
    expect(slides.map((s) => s.slideNumber)).toEqual([1, 2, 3]);
    expect(slides.map((s) => s.title)).toEqual(['Intro', 'Next', 'Conclusion']);
  });
});

describe('renderInline — inline text markdown parsing', () => {
  it('formats bold, italic, and inline code properly', () => {
    const markup = renderToStaticMarkup(
      <div>{renderInline('This is **bold** text and *italic* style with `const x = 1` code.')}</div>
    );
    expect(markup).toContain('>bold</strong>');
    expect(markup).toContain('class="font-semibold text-slate-900"');
    expect(markup).toContain('<em class="italic text-slate-800">italic</em>');
    expect(markup).toContain('<code class="rounded border border-slate-200/80 bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] font-medium text-indigo-700">const x = 1</code>');
  });
});

describe('renderMarkdownBlocks — structural markdown rendering', () => {
  it('renders headings with correct visual hierarchy and without literal # marks', () => {
    const md = `# Document Title\n\n## Section One\n\n### Subsection A\n\n#### Minor Detail`;
    const markup = renderToStaticMarkup(<div>{renderMarkdownBlocks(md)}</div>);
    expect(markup).toContain('<h1');
    expect(markup).toContain('Document Title');
    expect(markup).toContain('<h2');
    expect(markup).toContain('Section One');
    expect(markup).toContain('<h3');
    expect(markup).toContain('Subsection A');
    expect(markup).toContain('<h4');
    expect(markup).toContain('Minor Detail');
    expect(markup).not.toContain('# Document Title');
  });

  it('renders bulleted and numbered lists cleanly', () => {
    const md = `- First bullet\n- Second bullet\n\n1. Numbered one\n2. Numbered two`;
    const markup = renderToStaticMarkup(<div>{renderMarkdownBlocks(md)}</div>);
    expect(markup).toContain('<ul');
    expect(markup).toContain('First bullet');
    expect(markup).toContain('Second bullet');
    expect(markup).toContain('<ol');
    expect(markup).toContain('Numbered one');
    expect(markup).toContain('Numbered two');
  });

  it('renders tables with header and rows', () => {
    const md = `| Modifier | Class | Package | Subclass | World |\n| --- | --- | --- | --- | --- |\n| public | Yes | Yes | Yes | Yes |\n| private | Yes | No | No | No |`;
    const markup = renderToStaticMarkup(<div>{renderMarkdownBlocks(md)}</div>);
    expect(markup).toContain('<table');
    expect(markup).toContain('<thead');
    expect(markup).toContain('Modifier');
    expect(markup).toContain('<tbody');
    expect(markup).toContain('public');
    expect(markup).toContain('private');
  });

  it('renders internal page markers as clean page dividers, never as raw HTML comments', () => {
    const md = `<!-- page:2 -->\n\nParagraph after page break`;
    const markup = renderToStaticMarkup(<div>{renderMarkdownBlocks(md)}</div>);
    expect(markup).toContain('id="page-2"');
    expect(markup).toContain('Page 2');
    expect(markup).toContain('Paragraph after page break');
    expect(markup).not.toContain('<!-- page:2 -->');
  });

  it('detects and formats Java code blocks with code card and copy button', () => {
    const md = `class Student {\nprivate int a = 10;\nvoid display() {\nSystem.out.println(a);\n}}`;
    const markup = renderToStaticMarkup(<div>{renderMarkdownBlocks(md)}</div>);
    expect(markup).toContain('<pre');
    expect(markup).toContain('class Student {');
    expect(markup).toContain('java');
    expect(markup).toContain('Copy');
  });
});

describe('DocumentRenderer Component — PowerPoint presentation integration', () => {
  it('renders PPTX documents with slide cards, slide badges, and original download link', () => {
    const doc = {
      id: 'doc-pptx-1',
      title: 'UNIT 2 PPT',
      fileExt: 'pptx',
      pageCount: 39,
    };

    const markup = renderWithQuery(<DocumentRenderer document={doc} />, {
      '[ "document-text", "doc-pptx-1" ]': {
        status: 'READY',
        pageCount: 2,
        markdown: `<!-- page:1 -->\n\n## Slide 1: 24CSI025-OBJECT ORIENTED PROGRAMMING\n\nCourse Notes\n\n<!-- page:2 -->\n\n## Slide 2: UNIT II\n`,
        chunks: [],
      },
    });

    // Validates slide headers and badges
    expect(markup).toContain('Slide 1');
    expect(markup).toContain('24CSI025-OBJECT ORIENTED PROGRAMMING');
    expect(markup).toContain('Course Notes');
    expect(markup).toContain('Slide 2');
    expect(markup).toContain('UNIT II');

    // Validates that raw markdown / extraction markers are NOT rendered as literal text
    expect(markup).not.toContain('## Slide 1:');
    expect(markup).not.toContain('<!-- page:1 -->');
    expect(markup).not.toContain('<!-- page:2 -->');
    expect(markup).not.toContain('SLIDE 1–8');

    // Validates toolbar features
    expect(markup).toContain('Download Original');
    expect(markup).toContain('/api/documents/doc-pptx-1/file');
    expect(markup).toContain('Search slides');
    expect(markup).toContain('Jump to slide');
  });

  it('renders continuous document mode for DOCX documents', () => {
    const doc = {
      id: 'doc-docx-1',
      title: 'Cell Biology Notes',
      fileExt: 'docx',
      pageCount: 5,
    };

    const markup = renderWithQuery(<DocumentRenderer document={doc} />, {
      '[ "document-text", "doc-docx-1" ]': {
        status: 'READY',
        markdown: `# Chapter 1: Cell Biology\n\nCells are the basic structural units of life.\n\n- Eukaryotic\n- Prokaryotic`,
        chunks: [],
      },
    });

    expect(markup).toContain('Chapter 1: Cell Biology');
    expect(markup).toContain('Cells are the basic structural units of life.');
    expect(markup).toContain('Eukaryotic');
    expect(markup).toContain('Prokaryotic');
    expect(markup).not.toContain('# Chapter 1:');
  });
});
//
