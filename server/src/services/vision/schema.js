import { z } from 'zod';

export const SCHEMA_VERSION = 'vision-schema-1.2';
export const PIPELINE_VERSION = 'vis-v1.2';

export const VisualTypeEnum = z.enum([
  'FLOWCHART',
  'TREE_GRAPH',
  'ARCHITECTURE',
  'TABLE',
  'CHART',
  'ILLUSTRATION',
  'OTHER',
  'UNKNOWN',
]);

export const EntityCategoryEnum = z.enum([
  'node',
  'decision',
  'terminal',
  'actor',
  'component',
  'process',
  'database',
  'container',
  'subgraph',
  'annotation',
  'other',
]);

export const RelationTypeEnum = z.enum([
  'parent_of',
  'child_of',
  'points_to',
  'bidirectional_connect',
  'calls',
  'branches_yes',
  'branches_no',
  'contains',
  'data_flow',
  'associated_with',
]);

export const RelationDirectionEnum = z.enum([
  'directed',
  'undirected',
  'unknown',
]);

export const ProvenanceEnum = z.enum([
  'CONFIRMED_VISUAL',
  'INFERRED_SEMANTIC',
]);

// Normalized bounding box [ymin, xmin, ymax, xmax] in range 0-1000
export const BBoxSchema = z
  .tuple([
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
  ])
  .refine(([ymin, xmin, ymax, xmax]) => ymin <= ymax && xmin <= xmax, {
    message: 'Bounding box coordinates must satisfy ymin <= ymax and xmin <= xmax',
  });

export const EntitySchema = z.object({
  id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/, 'Entity id must be alphanumeric, hyphen, or underscore'),
  label: z.string().min(1).max(500),
  category: EntityCategoryEnum.default('node'),
  confidence: z.number().min(0).max(1).default(1.0),
  bbox: BBoxSchema.optional(),
  supportingOcrTokens: z.array(z.string().max(200)).max(50).default([]),
  description: z.string().max(1000).optional().nullable(),
});

export const RelationSchema = z.object({
  id: z.string().min(1).max(100),
  sourceId: z.string().min(1).max(100),
  targetId: z.string().min(1).max(100),
  relationType: RelationTypeEnum.default('points_to'),
  direction: RelationDirectionEnum.default('directed'),
  label: z.string().max(200).optional().nullable(),
  confidence: z.number().min(0).max(1).default(1.0),
  isAmbiguous: z.boolean().default(false),
  ambiguityReason: z.string().max(500).optional().nullable(),
  provenance: ProvenanceEnum.default('CONFIRMED_VISUAL'),
  connectorRegion: BBoxSchema.optional().nullable(),
  connectorPoints: z.array(z.tuple([z.number().min(0).max(1000), z.number().min(0).max(1000)])).max(20).optional().default([]),
});

export const TableCellSchema = z.object({
  rowIndex: z.number().int().min(0),
  columnIndex: z.number().int().min(0),
  role: z.enum(['header', 'data', 'total', 'stub', 'corner']).default('data'),
  text: z.string().max(1000).default(''),
  confidence: z.number().min(0).max(1).default(1.0),
  isEstimated: z.boolean().default(false),
});

export const ChartDataPointSchema = z.object({
  label: z.string().max(200),
  value: z.number().nullable(),
  series: z.string().max(200).optional().nullable(),
  valueOrigin: z.enum(['printed_label', 'axis_interpolation', 'visual_estimate', 'unreadable']).default('printed_label'),
  confidence: z.number().min(0).max(1).default(1.0),
});

export const ChartSchema = z.object({
  chartType: z.enum(['bar', 'line', 'pie', 'scatter', 'histogram', 'area', 'radar', 'other']).default('bar'),
  xAxisLabel: z.string().max(200).optional().nullable(),
  yAxisLabel: z.string().max(200).optional().nullable(),
  series: z.array(z.string().max(100)).max(20).default([]),
  dataPoints: z.array(ChartDataPointSchema).max(200).default([]),
  observedTrends: z.array(z.string().max(500)).max(20).default([]),
  confidence: z.number().min(0).max(1).default(1.0),
});

export const VisionDiagramAnalysisSchema = z.object({
  schemaVersion: z.string().default(SCHEMA_VERSION),
  visionPipelineVersion: z.string().default(PIPELINE_VERSION),
  visualType: VisualTypeEnum.default('UNKNOWN'),
  title: z.string().max(300).default(''),
  summary: z.string().max(2000).default(''),
  overallConfidence: z.number().min(0).max(1).default(1.0),
  entities: z.array(EntitySchema).max(100).default([]),
  relations: z.array(RelationSchema).max(150).default([]),
  tableCells: z.array(TableCellSchema).max(500).default([]),
  chart: ChartSchema.optional().nullable().default(null),
});

export function parseVisionOutput(rawJson) {
  const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  return VisionDiagramAnalysisSchema.parse(data);
}

export function safeParseVisionOutput(rawJson) {
  try {
    const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    return VisionDiagramAnalysisSchema.safeParse(data);
  } catch (err) {
    return {
      success: false,
      error: { message: `JSON parsing error: ${err.message}` },
    };
  }
}

//
