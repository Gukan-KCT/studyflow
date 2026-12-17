import { describe, it, expect } from 'vitest';
import {
  VisionDiagramAnalysisSchema,
  parseVisionOutput,
  safeParseVisionOutput,
  SCHEMA_VERSION,
  PIPELINE_VERSION,
} from '../src/services/vision/schema.js';

describe('Phase 3 Milestone 2 — Vision Schema Suite', () => {
  it('1. Validates valid flowchart output', () => {
    const raw = {
      visualType: 'FLOWCHART',
      title: 'Authentication Pipeline',
      summary: 'Handles user login and token generation',
      overallConfidence: 0.95,
      entities: [
        { id: 'node_start', label: 'User Enters Credentials', category: 'terminal' },
        { id: 'node_check', label: 'Verify Password Hash', category: 'decision' },
        { id: 'node_success', label: 'Issue JWT Token', category: 'process' },
      ],
      relations: [
        { id: 'rel_1', sourceId: 'node_start', targetId: 'node_check', relationType: 'points_to' },
        { id: 'rel_2', sourceId: 'node_check', targetId: 'node_success', relationType: 'branches_yes', label: 'Valid' },
      ],
      tableCells: [],
      chart: null,
    };

    const parsed = parseVisionOutput(raw);
    expect(parsed.visualType).toBe('FLOWCHART');
    expect(parsed.schemaVersion).toBe(SCHEMA_VERSION);
    expect(parsed.visionPipelineVersion).toBe(PIPELINE_VERSION);
    expect(parsed.entities).toHaveLength(3);
    expect(parsed.relations).toHaveLength(2);
  });

  it('2. Validates valid hierarchical tree diagram output', () => {
    const raw = {
      visualType: 'TREE_GRAPH',
      title: 'DOM Hierarchy',
      summary: 'Document tree representation',
      entities: [
        { id: 'root', label: 'Document', category: 'node' },
        { id: 'child_head', label: 'Head', category: 'node' },
        { id: 'child_body', label: 'Body', category: 'node' },
      ],
      relations: [
        { id: 'r1', sourceId: 'root', targetId: 'child_head', relationType: 'parent_of' },
        { id: 'r2', sourceId: 'root', targetId: 'child_body', relationType: 'parent_of' },
      ],
    };

    const parsed = parseVisionOutput(raw);
    expect(parsed.visualType).toBe('TREE_GRAPH');
    expect(parsed.relations[0].relationType).toBe('parent_of');
  });

  it('3. Validates valid raster table cell schema', () => {
    const raw = {
      visualType: 'TABLE',
      title: 'Exam Score Comparison',
      summary: 'Student scores table',
      tableCells: [
        { rowIndex: 0, columnIndex: 0, role: 'header', text: 'Student Name' },
        { rowIndex: 0, columnIndex: 1, role: 'header', text: 'Score' },
        { rowIndex: 1, columnIndex: 0, role: 'data', text: 'Alice' },
        { rowIndex: 1, columnIndex: 1, role: 'data', text: '95' },
      ],
    };

    const parsed = parseVisionOutput(raw);
    expect(parsed.visualType).toBe('TABLE');
    expect(parsed.tableCells).toHaveLength(4);
    expect(parsed.tableCells[0].role).toBe('header');
  });

  it('4. Validates valid chart schema and allows null values for unreadable points', () => {
    const raw = {
      visualType: 'CHART',
      title: 'Quarterly Sales Revenue',
      summary: 'Quarterly progression',
      chart: {
        chartType: 'bar',
        xAxisLabel: 'Quarter',
        yAxisLabel: 'Revenue ($k)',
        series: ['2025'],
        dataPoints: [
          { label: 'Q1', value: 150, valueOrigin: 'printed_label', confidence: 0.98 },
          { label: 'Q2', value: null, valueOrigin: 'unreadable', confidence: 0.4 },
        ],
        observedTrends: ['Strong upward growth in Q1'],
        confidence: 0.9,
      },
    };

    const parsed = parseVisionOutput(raw);
    expect(parsed.chart.chartType).toBe('bar');
    expect(parsed.chart.dataPoints[1].value).toBeNull();
    expect(parsed.chart.dataPoints[1].valueOrigin).toBe('unreadable');
  });

  it('5. Rejects out-of-range confidence values (< 0 or > 1)', () => {
    const invalidConfidence = {
      visualType: 'FLOWCHART',
      overallConfidence: 1.5, // Invalid > 1
    };
    const res = safeParseVisionOutput(invalidConfidence);
    expect(res.success).toBe(false);
  });

  it('6. Rejects inverted bounding box coordinates (ymin > ymax)', () => {
    const invertedBbox = {
      visualType: 'FLOWCHART',
      entities: [
        {
          id: 'n1',
          label: 'Test Node',
          bbox: [500, 100, 200, 300], // ymin (500) > ymax (200)
        },
      ],
    };
    const res = safeParseVisionOutput(invertedBbox);
    expect(res.success).toBe(false);
  });

  it('7. Preserves uncertain relationships and ambiguity reasons', () => {
    const raw = {
      visualType: 'ARCHITECTURE',
      title: 'Microservices',
      summary: 'Service communication',
      entities: [
        { id: 'svc_a', label: 'Auth Service' },
        { id: 'svc_b', label: 'User Service' },
      ],
      relations: [
        {
          id: 'rel_uncertain',
          sourceId: 'svc_a',
          targetId: 'svc_b',
          isAmbiguous: true,
          ambiguityReason: 'Line dashed and partially occluded',
          provenance: 'INFERRED_SEMANTIC',
          confidence: 0.6,
        },
      ],
    };

    const parsed = parseVisionOutput(raw);
    expect(parsed.relations[0].isAmbiguous).toBe(true);
    expect(parsed.relations[0].provenance).toBe('INFERRED_SEMANTIC');
    expect(parsed.relations[0].ambiguityReason).toContain('partially occluded');
  });
});

//
