/**
 * Deterministic Mermaid Diagram Compiler and Sanitizer.
 * Translates validated semantic entities and relationships into clean, executable Mermaid code.
 * Enforces strict label escaping, safe node IDs, and visual vs. inferred connector styling.
 */

/**
 * Sanitizes an entity ID into a safe Mermaid node identifier (e.g. `N_node_1`).
 */
export function sanitizeNodeId(rawId) {
  if (!rawId || typeof rawId !== 'string') return 'N_unknown';
  const cleaned = rawId.replace(/[^a-zA-Z0-9_]/g, '_');
  // Check if completely empty or contains only underscores
  if (!cleaned || cleaned.replace(/_+/g, '') === '') {
    return 'N_node';
  }
  // Mermaid IDs must start with a letter
  if (/^[0-9_]/.test(cleaned)) {
    return `N_${cleaned}`;
  }
  return cleaned;
}

/**
 * Deterministically allocates collision-free safe Mermaid identifiers for all entities.
 * Resolves collisions using numeric suffixes without stealing other entities' natural base IDs.
 */
export function allocateSafeNodeIds(entities = []) {
  const idMap = new Map();
  const allocated = new Set();

  // First pass: collect all naturally sanitized base IDs
  const allBaseIds = new Set();
  for (const entity of entities) {
    if (!entity || !entity.id) continue;
    allBaseIds.add(sanitizeNodeId(entity.id));
  }

  // Second pass: allocate unique IDs deterministically
  for (const entity of entities) {
    if (!entity || !entity.id) continue;
    if (idMap.has(entity.id)) continue;

    const baseId = sanitizeNodeId(entity.id);
    let candidate = baseId;
    let suffix = 1;

    // Resolve collision: candidate already taken OR candidate would steal another entity's natural base ID
    while (allocated.has(candidate) || (candidate !== baseId && allBaseIds.has(candidate))) {
      candidate = `${baseId}_${suffix}`;
      suffix++;
    }

    allocated.add(candidate);
    idMap.set(entity.id, candidate);
  }

  return idMap;
}

/**
 * Sanitizes a node label to prevent syntax errors, HTML injection, and control character breakage.
 */
export function sanitizeLabel(label) {
  if (!label || typeof label !== 'string') return '';

  return label
    // Strip script and html tags
    .replace(/<[^>]*>/g, '')
    // Replace double quotes with escaped quotes
    .replace(/"/g, '&quot;')
    // Strip control characters and carriage returns
    .replace(/[\r\n\t]+/g, ' ')
    // Replace problematic pipe characters that break edge labels
    .replace(/\|/g, '/')
    .trim();
}

/**
 * Determines the Mermaid connector syntax based on direction, provenance, and ambiguity.
 */
export function getConnectorSyntax(relation) {
  const isAmbiguous = relation.isAmbiguous || relation.provenance === 'INFERRED_SEMANTIC';
  const isDirected = relation.direction !== 'undirected';

  const labelPart = relation.label ? `|${sanitizeLabel(relation.label)}|` : '';

  if (isDirected) {
    // Solid arrow for confirmed visual, dashed arrow for inferred/ambiguous
    return isAmbiguous ? `-.->${labelPart}` : `-->${labelPart}`;
  } else {
    // Solid line for confirmed, dashed line for inferred/ambiguous
    return isAmbiguous ? `-.-${labelPart}` : `---${labelPart}`;
  }
}

/**
 * Deterministically structural validation for compiled Mermaid code.
 */
export function validateMermaidStructure(mermaidCode) {
  if (!mermaidCode || typeof mermaidCode !== 'string') return false;
  const lines = mermaidCode.trim().split('\n').map((l) => l.trim()).filter(Boolean);

  if (lines.length === 0) return false;

  // Header check
  const header = lines[0];
  if (!/^flowchart (TD|TB|LR|RL)|graph (TD|TB|LR|RL)/i.test(header)) {
    return false;
  }

  // Bracket balance check on node declarations
  for (const line of lines.slice(1)) {
    // Check balanced quotes
    const quoteCount = (line.match(/"/g) || []).length;
    if (quoteCount % 2 !== 0) return false;

    // Check balanced brackets outside quotes
    let squareCount = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') inQuotes = !inQuotes;
      if (!inQuotes) {
        if (line[i] === '[') squareCount++;
        if (line[i] === ']') squareCount--;
      }
    }
    if (squareCount !== 0) return false;
  }

  return true;
}

/**
 * Generates structured Markdown bullet relations as a fallback if Mermaid compilation fails.
 */
export function generateMarkdownFallback(entities, relations) {
  const entityMap = new Map(entities.map((e) => [e.id, e.label]));
  const lines = ['### Relationships (Text Representation)'];

  for (const rel of relations) {
    const src = entityMap.get(rel.sourceId) || rel.sourceId;
    const tgt = entityMap.get(rel.targetId) || rel.targetId;
    const arrow = rel.direction === 'undirected' ? '---' : '-->';
    const tag = rel.isAmbiguous ? ' (inferred / ambiguous)' : '';
    const label = rel.label ? ` [${rel.label}]` : '';
    lines.push(`- **${src}** ${arrow}${label} **${tgt}**${tag}`);
  }

  return lines.join('\n');
}

/**
 * Compiles validated entities and relationships into an executable Mermaid diagram string.
 */
export function compileToMermaid({ visualType = 'FLOWCHART', entities = [], relations = [] } = {}) {
  if (!entities || entities.length === 0) {
    return null;
  }

  // Direction: Architecture and wide diagrams default to LR, processes to TD
  const direction = visualType === 'ARCHITECTURE' ? 'flowchart LR' : 'flowchart TD';
  const lines = [direction];

  // Map of collision-free safe IDs
  const idMap = allocateSafeNodeIds(entities);
  for (const entity of entities) {
    const safeId = idMap.get(entity.id);
    if (!safeId) continue;

    const safeText = sanitizeLabel(entity.label);
    // Entity shapes based on category
    if (entity.category === 'decision') {
      lines.push(`    ${safeId}{"${safeText}"}`);
    } else if (entity.category === 'terminal') {
      lines.push(`    ${safeId}(["${safeText}"])`);
    } else if (entity.category === 'database') {
      lines.push(`    ${safeId}[("${safeText}")]`);
    } else {
      lines.push(`    ${safeId}["${safeText}"]`);
    }
  }

  // Relations
  for (const rel of relations) {
    const srcId = idMap.get(rel.sourceId);
    const tgtId = idMap.get(rel.targetId);

    if (!srcId || !tgtId) continue;

    const connector = getConnectorSyntax(rel);
    lines.push(`    ${srcId} ${connector} ${tgtId}`);
  }

  const compiled = lines.join('\n');

  if (!validateMermaidStructure(compiled)) {
    return generateMarkdownFallback(entities, relations);
  }

  return compiled;
}

//
