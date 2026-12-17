import { compileToMermaid } from './mermaidCompiler.js';

/**
 * Formats a raster table from structured tableCells into a Markdown table.
 */
export function formatTableMarkdown(tableCells = []) {
  if (!tableCells || tableCells.length === 0) return '';

  let maxRow = 0;
  let maxCol = 0;
  for (const cell of tableCells) {
    if (cell.rowIndex > maxRow) maxRow = cell.rowIndex;
    if (cell.columnIndex > maxCol) maxCol = cell.columnIndex;
  }

  // Build grid
  const grid = Array.from({ length: maxRow + 1 }, () =>
    Array.from({ length: maxCol + 1 }, () => '')
  );

  for (const cell of tableCells) {
    grid[cell.rowIndex][cell.columnIndex] = cell.text.replace(/\|/g, '\\|');
  }

  if (grid.length === 0) return '';

  const headerRow = grid[0];
  const headerLine = `| ${headerRow.join(' | ')} |`;
  const separatorLine = `| ${headerRow.map(() => '---').join(' | ')} |`;
  const dataLines = grid.slice(1).map((row) => `| ${row.join(' | ')} |`);

  return ['### Extracted Table Data', headerLine, separatorLine, ...dataLines].join('\n');
}

/**
 * Formats a chart data structure into a Markdown summary with data points and trends.
 */
export function formatChartMarkdown(chart) {
  if (!chart) return '';

  const lines = ['### Chart Analysis'];
  if (chart.chartType) lines.push(`**Chart Type:** ${chart.chartType}`);
  if (chart.xAxisLabel) lines.push(`**X-Axis:** ${chart.xAxisLabel}`);
  if (chart.yAxisLabel) lines.push(`**Y-Axis:** ${chart.yAxisLabel}`);

  if (chart.dataPoints && chart.dataPoints.length > 0) {
    lines.push('\n| Data Point | Value | Series | Origin |');
    lines.push('| --- | --- | --- | --- |');
    for (const dp of chart.dataPoints) {
      const valStr = dp.value != null ? String(dp.value) : '*(unreadable)*';
      const seriesStr = dp.series || '-';
      lines.push(`| ${dp.label} | ${valStr} | ${seriesStr} | ${dp.valueOrigin} |`);
    }
  }

  if (chart.observedTrends && chart.observedTrends.length > 0) {
    lines.push('\n**Observed Trends:**');
    for (const trend of chart.observedTrends) {
      lines.push(`- ${trend}`);
    }
  }

  return lines.join('\n');
}

/**
 * Converts validated semantic diagram analysis into a comprehensive educational Markdown block.
 */
export function formatSemanticAnalysisToMarkdown(analysis, { slideNumber, pageNumber, mermaidOverride = null } = {}) {
  if (!analysis) return '';

  const title = analysis.title || 'Visual Diagram Analysis';
  const pageTag = slideNumber ? ` (Slide ${slideNumber})` : pageNumber ? ` (Page ${pageNumber})` : '';

  const sections = [];

  // 1. Header & Summary
  sections.push(`## Visual Diagram Analysis: ${title}${pageTag}`);
  if (analysis.summary) {
    sections.push(`**Summary:** ${analysis.summary}`);
  }
  sections.push(`**Diagram Type:** ${analysis.visualType}`);

  // 2. Entities
  if (analysis.entities && analysis.entities.length > 0) {
    const entityLines = ['### Key Components & Entities'];
    for (const entity of analysis.entities) {
      const desc = entity.description ? ` — ${entity.description}` : '';
      const cat = entity.category !== 'node' ? ` *(${entity.category})*` : '';
      entityLines.push(`- **${entity.label}**${cat}${desc}`);
    }
    sections.push(entityLines.join('\n'));
  }

  // 3. Relationships
  if (analysis.relations && analysis.relations.length > 0) {
    const entityMap = new Map(analysis.entities.map((e) => [e.id, e.label]));
    const relLines = ['### Semantic Relationships'];

    for (const rel of analysis.relations) {
      const src = entityMap.get(rel.sourceId) || rel.sourceId;
      const tgt = entityMap.get(rel.targetId) || rel.targetId;
      const arrow = rel.direction === 'undirected' ? '↔' : '→';
      const label = rel.label ? ` [${rel.label}]` : '';
      const confidence = `${Math.round(rel.confidence * 100)}%`;
      const ambiguousNotice = rel.isAmbiguous
        ? ` *(Ambiguous: ${rel.ambiguityReason || 'unverified'})*`
        : '';

      relLines.push(
        `- **${src}** ${arrow} **${tgt}**${label} — ${rel.relationType} (confidence: ${confidence}, ${rel.provenance})${ambiguousNotice}`
      );
    }
    sections.push(relLines.join('\n'));
  }

  // 4. Mermaid Diagram (if visual type is graph/flowchart/architecture/tree)
  const isDiagramType =
    analysis.visualType === 'FLOWCHART' ||
    analysis.visualType === 'TREE_GRAPH' ||
    analysis.visualType === 'ARCHITECTURE' ||
    (analysis.entities.length > 0 && analysis.relations.length > 0);

  if (isDiagramType) {
    const mermaidCode = mermaidOverride || compileToMermaid(analysis);
    if (mermaidCode) {
      if (mermaidCode.startsWith('flowchart') || mermaidCode.startsWith('graph')) {
        sections.push(`### Visual Flowchart\n\n\`\`\`mermaid\n${mermaidCode}\n\`\`\``);
      } else {
        sections.push(mermaidCode); // Fallback text representation
      }
    }
  }

  // 5. Table Data (if present)
  if (analysis.tableCells && analysis.tableCells.length > 0) {
    sections.push(formatTableMarkdown(analysis.tableCells));
  }

  // 6. Chart Data (if present)
  if (analysis.chart) {
    sections.push(formatChartMarkdown(analysis.chart));
  }

  // 7. Grounding, Provenance & Evidence
  const evidenceLines = ['### Evidence & Confidence Assessment'];
  evidenceLines.push(`- **Overall Semantic Confidence:** ${Math.round(analysis.overallConfidence * 100)}%`);

  const ocrTokens = analysis.entities.flatMap((e) => e.supportingOcrTokens || []);
  if (ocrTokens.length > 0) {
    const uniqueTokens = Array.from(new Set(ocrTokens)).slice(0, 10);
    evidenceLines.push(`- **Corroborating OCR Evidence:** ${uniqueTokens.map((t) => `\`${t}\``).join(', ')}`);
  }

  const ambiguousCount = analysis.relations.filter((r) => r.isAmbiguous).length;
  if (ambiguousCount > 0) {
    evidenceLines.push(`- **Notice:** ${ambiguousCount} relationship(s) have inferred or uncertain visual paths and are rendered with dashed connectors.`);
  }

  sections.push(evidenceLines.join('\n'));

  return sections.join('\n\n');
}

//
