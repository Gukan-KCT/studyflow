import { safeParseVisionOutput } from './schema.js';

export const MAX_ENTITIES = 100;
export const MAX_RELATIONS = 150;
export const MAX_TABLE_CELLS = 500;
export const MAX_CHART_POINTS = 200;
export const UNCERTAIN_CONFIDENCE_THRESHOLD = 0.7;

/**
 * Validates structural and semantic invariants of a VisionDiagramAnalysis object.
 * Guarantees that:
 * 1. Zod schema validation passes.
 * 2. Every relation's sourceId and targetId references a real entity.
 * 3. Entity IDs and Relation IDs are unique.
 * 4. Uncertainty is preserved (low confidence is flagged as ambiguous, not silently discarded).
 * 5. Resource bounds are enforced.
 * 6. Never throws uncaught exceptions or crashes caller.
 */
export function validateSemanticAnalysis(rawInput) {
  const errors = [];
  const warnings = [];

  // Handle string input safely
  let rawData = rawInput;
  if (typeof rawInput === 'string') {
    try {
      rawData = JSON.parse(rawInput);
    } catch (err) {
      return {
        isValid: false,
        errors: [`JSON parsing error: ${err.message}`],
        warnings: [],
        sanitizedAnalysis: null,
      };
    }
  }

  // Pre-truncate bounds on raw object to gracefully enforce resource limits without throwing schema violations
  const truncatedEntityIds = new Set();
  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    if (Array.isArray(rawData.entities) && rawData.entities.length > MAX_ENTITIES) {
      warnings.push(`Entity count exceeded ${MAX_ENTITIES} (truncated from ${rawData.entities.length})`);
      const retained = rawData.entities.slice(0, MAX_ENTITIES);
      const discarded = rawData.entities.slice(MAX_ENTITIES);
      for (const e of discarded) {
        if (e && e.id) truncatedEntityIds.add(String(e.id));
      }
      rawData = { ...rawData, entities: retained };
    }
    if (Array.isArray(rawData.relations) && rawData.relations.length > MAX_RELATIONS) {
      warnings.push(`Relation count exceeded ${MAX_RELATIONS} (truncated from ${rawData.relations.length})`);
      rawData = { ...rawData, relations: rawData.relations.slice(0, MAX_RELATIONS) };
    }
    if (Array.isArray(rawData.tableCells) && rawData.tableCells.length > MAX_TABLE_CELLS) {
      warnings.push(`Table cell count exceeded ${MAX_TABLE_CELLS} (truncated from ${rawData.tableCells.length})`);
      rawData = { ...rawData, tableCells: rawData.tableCells.slice(0, MAX_TABLE_CELLS) };
    }
    if (rawData.chart?.dataPoints && Array.isArray(rawData.chart.dataPoints) && rawData.chart.dataPoints.length > MAX_CHART_POINTS) {
      warnings.push(`Chart point count exceeded ${MAX_CHART_POINTS} (truncated from ${rawData.chart.dataPoints.length})`);
      rawData = {
        ...rawData,
        chart: {
          ...rawData.chart,
          dataPoints: rawData.chart.dataPoints.slice(0, MAX_CHART_POINTS),
        },
      };
    }
  }

  // 1. Schema-level parsing and validation
  const parsed = safeParseVisionOutput(rawData);
  if (!parsed.success) {
    const errorMsg = parsed.error?.errors
      ? parsed.error.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ')
      : parsed.error?.message || 'Schema validation failure';
    return {
      isValid: false,
      errors: [errorMsg],
      warnings: [],
      sanitizedAnalysis: null,
    };
  }

  const analysis = parsed.data;

  // 2. Resource bound enforcement (defense in depth)
  if (analysis.entities.length > MAX_ENTITIES) {
    warnings.push(`Entity count exceeded ${MAX_ENTITIES} (truncated from ${analysis.entities.length})`);
    const discarded = analysis.entities.slice(MAX_ENTITIES);
    for (const e of discarded) {
      if (e && e.id) truncatedEntityIds.add(String(e.id));
    }
    analysis.entities = analysis.entities.slice(0, MAX_ENTITIES);
  }
  if (analysis.relations.length > MAX_RELATIONS) {
    warnings.push(`Relation count exceeded ${MAX_RELATIONS} (truncated from ${analysis.relations.length})`);
    analysis.relations = analysis.relations.slice(0, MAX_RELATIONS);
  }
  if (analysis.tableCells.length > MAX_TABLE_CELLS) {
    warnings.push(`Table cell count exceeded ${MAX_TABLE_CELLS} (truncated from ${analysis.tableCells.length})`);
    analysis.tableCells = analysis.tableCells.slice(0, MAX_TABLE_CELLS);
  }
  if (analysis.chart?.dataPoints && analysis.chart.dataPoints.length > MAX_CHART_POINTS) {
    warnings.push(`Chart point count exceeded ${MAX_CHART_POINTS} (truncated from ${analysis.chart.dataPoints.length})`);
    analysis.chart.dataPoints = analysis.chart.dataPoints.slice(0, MAX_CHART_POINTS);
  }

  // 3. Entity validation & unique ID tracking
  const entityMap = new Map();
  const seenEntityIds = new Set();
  const validEntities = [];

  for (const entity of analysis.entities) {
    if (seenEntityIds.has(entity.id)) {
      errors.push(`Duplicate entity ID detected: "${entity.id}"`);
      continue;
    }
    seenEntityIds.add(entity.id);

    if (!entity.label || typeof entity.label !== 'string' || entity.label.trim() === '') {
      errors.push(`Entity "${entity.id}" has an empty or invalid label`);
      continue;
    }

    entityMap.set(entity.id, entity);
    validEntities.push(entity);
  }

  analysis.entities = validEntities;

  // 4. Relationship validation & referential integrity
  const seenRelationIds = new Set();
  const validRelations = [];
  let prunedDueToTruncationCount = 0;

  for (const relation of analysis.relations) {
    if (seenRelationIds.has(relation.id)) {
      errors.push(`Duplicate relation ID detected: "${relation.id}"`);
      continue;
    }
    seenRelationIds.add(relation.id);

    // Prune relationships whose endpoints reference entities removed during truncation
    const sourceTruncated = truncatedEntityIds.has(relation.sourceId);
    const targetTruncated = truncatedEntityIds.has(relation.targetId);

    if (sourceTruncated || targetTruncated) {
      prunedDueToTruncationCount++;
      continue;
    }

    const sourceExists = entityMap.has(relation.sourceId);
    const targetExists = entityMap.has(relation.targetId);

    if (!sourceExists) {
      errors.push(`Relation "${relation.id}" references non-existent sourceId: "${relation.sourceId}"`);
      continue;
    }
    if (!targetExists) {
      errors.push(`Relation "${relation.id}" references non-existent targetId: "${relation.targetId}"`);
      continue;
    }

    // Self-referencing edge check
    if (relation.sourceId === relation.targetId) {
      if (relation.relationType !== 'calls' && relation.relationType !== 'points_to') {
        warnings.push(`Self-referencing relation "${relation.id}" on "${relation.sourceId}" flagged`);
      }
    }

    // Direction consistency
    if (relation.relationType === 'bidirectional_connect' && relation.direction === 'directed') {
      relation.direction = 'undirected';
      warnings.push(`Relation "${relation.id}" was marked directed but has bidirectional_connect; coerced to undirected`);
    }

    // Uncertainty preservation: Low-confidence relations must NOT be disguised as confirmed visual links
    if (relation.confidence < UNCERTAIN_CONFIDENCE_THRESHOLD) {
      if (!relation.isAmbiguous) {
        relation.isAmbiguous = true;
        relation.ambiguityReason = relation.ambiguityReason || `Low visual confidence (${Math.round(relation.confidence * 100)}%)`;
      }
      relation.provenance = 'INFERRED_SEMANTIC';
    }

    validRelations.push(relation);
  }

  if (prunedDueToTruncationCount > 0) {
    warnings.push(`Pruned ${prunedDueToTruncationCount} relationship(s) referencing entities removed by truncation`);
  }

  analysis.relations = validRelations;

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    sanitizedAnalysis: errors.length === 0 ? analysis : null,
  };
}
//
