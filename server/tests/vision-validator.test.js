import { describe, it, expect } from 'vitest';
import {
  validateSemanticAnalysis,
  MAX_ENTITIES,
  MAX_RELATIONS,
  MAX_TABLE_CELLS,
  UNCERTAIN_CONFIDENCE_THRESHOLD,
} from '../src/services/vision/validator.js';

describe('Phase 3 Milestone 2 — Semantic Validator Suite', () => {
  it('1. Rejects duplicate entity IDs', () => {
    const raw = {
      visualType: 'FLOWCHART',
      entities: [
        { id: 'node_1', label: 'First Node' },
        { id: 'node_1', label: 'Duplicate Node' },
      ],
      relations: [],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(false);
    expect(res.errors[0]).toContain('Duplicate entity ID detected');
  });

  it('2. Rejects relations with non-existent sourceId or targetId', () => {
    const raw = {
      visualType: 'FLOWCHART',
      entities: [{ id: 'node_1', label: 'Only Node' }],
      relations: [
        { id: 'rel_1', sourceId: 'node_1', targetId: 'ghost_node' },
        { id: 'rel_2', sourceId: 'phantom_node', targetId: 'node_1' },
      ],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(false);
    expect(res.errors).toHaveLength(2);
    expect(res.errors[0]).toContain('ghost_node');
    expect(res.errors[1]).toContain('phantom_node');
  });

  it('3. Rejects duplicate relation IDs', () => {
    const raw = {
      visualType: 'FLOWCHART',
      entities: [
        { id: 'n1', label: 'N1' },
        { id: 'n2', label: 'N2' },
      ],
      relations: [
        { id: 'edge_1', sourceId: 'n1', targetId: 'n2' },
        { id: 'edge_1', sourceId: 'n2', targetId: 'n1' },
      ],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(false);
    expect(res.errors[0]).toContain('Duplicate relation ID detected');
  });

  it('4. Automatically flags low-confidence relations as ambiguous and inferred', () => {
    const raw = {
      visualType: 'FLOWCHART',
      entities: [
        { id: 'n1', label: 'Step 1' },
        { id: 'n2', label: 'Step 2' },
      ],
      relations: [
        {
          id: 'rel_low',
          sourceId: 'n1',
          targetId: 'n2',
          confidence: 0.55, // Low (< 0.7)
          isAmbiguous: false,
          provenance: 'CONFIRMED_VISUAL',
        },
      ],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(true);
    const sanitized = res.sanitizedAnalysis.relations[0];
    // Uncertainty must be preserved:
    expect(sanitized.isAmbiguous).toBe(true);
    expect(sanitized.provenance).toBe('INFERRED_SEMANTIC');
    expect(sanitized.ambiguityReason).toContain('Low visual confidence (55%)');
  });

  it('5. Enforces resource bounds safely without crashing', () => {
    // 120 entities (exceeds MAX_ENTITIES = 100)
    const entities = Array.from({ length: 120 }, (_, i) => ({
      id: `node_${i}`,
      label: `Node ${i}`,
    }));

    const raw = {
      visualType: 'FLOWCHART',
      entities,
      relations: [],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(true);
    expect(res.sanitizedAnalysis.entities).toHaveLength(MAX_ENTITIES);
    expect(res.warnings[0]).toContain('Entity count exceeded 100');
  });

  it('6. Rejects entities with empty labels', () => {
    const raw = {
      visualType: 'FLOWCHART',
      entities: [{ id: 'n1', label: '   ' }],
      relations: [],
    };

    const res = validateSemanticAnalysis(raw);
    expect(res.isValid).toBe(false);
    expect(res.errors[0]).toContain('empty or invalid label');
  });

  it('7. Handles malformed JSON strings gracefully without throwing', () => {
    const res = validateSemanticAnalysis('{ not valid json ...');
    expect(res.isValid).toBe(false);
    expect(res.errors[0]).toContain('JSON parsing error');
  });

  describe('F-01 Regression Suite — Orphaned Relation Pruning on Entity Truncation', () => {
    it('8. Validates exactly 100 entities without truncation or relation pruning', () => {
      const entities = Array.from({ length: 100 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r1', sourceId: 'node_0', targetId: 'node_99' },
        { id: 'r2', sourceId: 'node_50', targetId: 'node_51' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.entities).toHaveLength(100);
      expect(res.sanitizedAnalysis.relations).toHaveLength(2);
      expect(res.warnings).toHaveLength(0);
      expect(res.errors).toHaveLength(0);
    });

    it('9. Handles 101 entities with relations exclusively among retained entities', () => {
      const entities = Array.from({ length: 101 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      // Relations only reference retained entities node_0 to node_99
      const relations = [
        { id: 'r1', sourceId: 'node_10', targetId: 'node_20' },
        { id: 'r2', sourceId: 'node_20', targetId: 'node_30' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.entities).toHaveLength(100);
      expect(res.sanitizedAnalysis.relations).toHaveLength(2);
      expect(res.warnings).toHaveLength(1);
      expect(res.warnings[0]).toContain('Entity count exceeded 100 (truncated from 101)');
      expect(res.errors).toHaveLength(0);
    });

    it('10. Safely prunes relation from a retained entity to a truncated entity', () => {
      const entities = Array.from({ length: 105 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r_valid', sourceId: 'node_1', targetId: 'node_2' },
        { id: 'r_to_trunc', sourceId: 'node_1', targetId: 'node_104' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.entities).toHaveLength(100);
      expect(res.sanitizedAnalysis.relations).toHaveLength(1);
      expect(res.sanitizedAnalysis.relations[0].id).toBe('r_valid');
      expect(res.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Entity count exceeded 100'),
          expect.stringContaining('Pruned 1 relationship(s) referencing entities removed by truncation'),
        ])
      );
      expect(res.errors).toHaveLength(0);
    });

    it('11. Safely prunes relation from a truncated entity to a retained entity', () => {
      const entities = Array.from({ length: 105 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r_from_trunc', sourceId: 'node_101', targetId: 'node_5' },
        { id: 'r_valid', sourceId: 'node_5', targetId: 'node_6' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.entities).toHaveLength(100);
      expect(res.sanitizedAnalysis.relations).toHaveLength(1);
      expect(res.sanitizedAnalysis.relations[0].id).toBe('r_valid');
      expect(res.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Pruned 1 relationship(s) referencing entities removed by truncation'),
        ])
      );
    });

    it('12. Safely prunes relations where both source and target are truncated', () => {
      const entities = Array.from({ length: 110 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r_both_trunc', sourceId: 'node_101', targetId: 'node_105' },
        { id: 'r_valid', sourceId: 'node_0', targetId: 'node_1' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.relations).toHaveLength(1);
      expect(res.sanitizedAnalysis.relations[0].id).toBe('r_valid');
    });

    it('13. Handles multiple references to truncated entities and preserves original relation order', () => {
      const entities = Array.from({ length: 120 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r1', sourceId: 'node_1', targetId: 'node_2' },
        { id: 'r2_trunc', sourceId: 'node_1', targetId: 'node_105' },
        { id: 'r3', sourceId: 'node_2', targetId: 'node_3' },
        { id: 'r4_trunc', sourceId: 'node_110', targetId: 'node_3' },
        { id: 'r5_trunc', sourceId: 'node_115', targetId: 'node_118' },
        { id: 'r6', sourceId: 'node_3', targetId: 'node_4' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAnalysis.relations).toHaveLength(3);
      expect(res.sanitizedAnalysis.relations.map((r) => r.id)).toEqual(['r1', 'r3', 'r6']);
      expect(res.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Pruned 3 relationship(s) referencing entities removed by truncation'),
        ])
      );
    });

    it('14. Does not prune relations referencing truly non-existent (ghost) entities', () => {
      const entities = Array.from({ length: 105 }, (_, i) => ({
        id: `node_${i}`,
        label: `Node ${i}`,
      }));
      const relations = [
        { id: 'r_to_trunc', sourceId: 'node_1', targetId: 'node_102' },
        { id: 'r_ghost', sourceId: 'node_1', targetId: 'ghost_never_existed' },
      ];

      const res = validateSemanticAnalysis({ visualType: 'FLOWCHART', entities, relations });
      expect(res.isValid).toBe(false);
      expect(res.errors).toHaveLength(1);
      expect(res.errors[0]).toContain('ghost_never_existed');
      expect(res.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Pruned 1 relationship(s) referencing entities removed by truncation'),
        ])
      );
    });
  });
});

//
