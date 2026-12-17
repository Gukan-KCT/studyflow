import { describe, it, expect } from 'vitest';
import {
  sanitizeNodeId,
  allocateSafeNodeIds,
  sanitizeLabel,
  getConnectorSyntax,
  validateMermaidStructure,
  generateMarkdownFallback,
  compileToMermaid,
} from '../src/services/vision/mermaidCompiler.js';

describe('Phase 3 Milestone 2 — Deterministic Mermaid Compiler Suite', () => {
  it('1. Compiles a valid hierarchical tree diagram', () => {
    const entities = [
      { id: 'root', label: 'Company Leadership', category: 'node' },
      { id: 'eng', label: 'Engineering VP', category: 'node' },
      { id: 'sales', label: 'Sales VP', category: 'node' },
    ];
    const relations = [
      { id: 'r1', sourceId: 'root', targetId: 'eng', direction: 'directed' },
      { id: 'r2', sourceId: 'root', targetId: 'sales', direction: 'directed' },
    ];

    const result = compileToMermaid({ visualType: 'TREE_GRAPH', entities, relations });
    expect(result).toContain('flowchart TD');
    expect(result).toContain('root["Company Leadership"]');
    expect(result).toContain('eng["Engineering VP"]');
    expect(result).toContain('sales["Sales VP"]');
    expect(result).toContain('root --> eng');
    expect(result).toContain('root --> sales');
    expect(validateMermaidStructure(result)).toBe(true);
  });

  it('2. Compiles flowchart branches with decision, terminal, and database shapes', () => {
    const entities = [
      { id: 'start', label: 'Begin Request', category: 'terminal' },
      { id: 'check', label: 'Is Authenticated?', category: 'decision' },
      { id: 'db', label: 'User Database', category: 'database' },
      { id: 'proc', label: 'Process Token', category: 'process' },
    ];
    const relations = [
      { id: 'r1', sourceId: 'start', targetId: 'check', direction: 'directed' },
      { id: 'r2', sourceId: 'check', targetId: 'db', direction: 'directed', label: 'Yes' },
      { id: 'r3', sourceId: 'db', targetId: 'proc', direction: 'directed' },
    ];

    const result = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
    expect(result).toContain('start(["Begin Request"])');
    expect(result).toContain('check{"Is Authenticated?"}');
    expect(result).toContain('db[("User Database")]');
    expect(result).toContain('proc["Process Token"]');
    expect(result).toContain('check -->|Yes| db');
  });

  it('3. Generates directed graph connections (-->)', () => {
    const rel = {
      id: 'r1',
      sourceId: 'a',
      targetId: 'b',
      direction: 'directed',
      isAmbiguous: false,
      provenance: 'CONFIRMED_VISUAL',
    };
    const syntax = getConnectorSyntax(rel);
    expect(syntax).toBe('-->');
  });

  it('4. Generates undirected graph connections (---)', () => {
    const rel = {
      id: 'r1',
      sourceId: 'a',
      targetId: 'b',
      direction: 'undirected',
      isAmbiguous: false,
      provenance: 'CONFIRMED_VISUAL',
    };
    const syntax = getConnectorSyntax(rel);
    expect(syntax).toBe('---');
  });

  it('5. Compiles ambiguous / inferred connections with dashed lines (-.-> and -.-)', () => {
    const directedAmbiguous = {
      id: 'r1',
      direction: 'directed',
      isAmbiguous: true,
      provenance: 'INFERRED_SEMANTIC',
      label: 'Maybe',
    };
    expect(getConnectorSyntax(directedAmbiguous)).toBe('-.->|Maybe|');

    const undirectedAmbiguous = {
      id: 'r2',
      direction: 'undirected',
      isAmbiguous: true,
      provenance: 'INFERRED_SEMANTIC',
    };
    expect(getConnectorSyntax(undirectedAmbiguous)).toBe('-.-');
  });

  it('6. Sanitizes special characters and quotes in labels', () => {
    const label = 'Node with "quotes" and |pipes| & ampersands';
    const sanitized = sanitizeLabel(label);
    expect(sanitized).not.toContain('"');
    expect(sanitized).toContain('&quot;quotes&quot;');
    expect(sanitized).not.toContain('|');
    expect(sanitized).toContain('/pipes/');
  });

  it('7. Strips HTML and script tags to prevent XSS / diagram injection', () => {
    const malicious = '<script>alert("XSS")</script><b>Bold Title</b>';
    const sanitized = sanitizeLabel(malicious);
    expect(sanitized).not.toContain('<script>');
    expect(sanitized).not.toContain('</script>');
    expect(sanitized).not.toContain('<b>');
    expect(sanitized).not.toContain('</b>');
    expect(sanitized).toBe('alert(&quot;XSS&quot;)Bold Title');
  });

  it('8. Sanitizes node IDs starting with numbers or symbols into safe identifiers', () => {
    expect(sanitizeNodeId('123_step')).toBe('N_123_step');
    expect(sanitizeNodeId('_start')).toBe('N__start');
    expect(sanitizeNodeId('validNode')).toBe('validNode');
    expect(sanitizeNodeId('node-with-hyphen')).toBe('node_with_hyphen');
  });

  it('9. Safely skips relations referencing non-existent entity IDs', () => {
    const entities = [{ id: 'n1', label: 'Sole Node', category: 'node' }];
    const relations = [{ id: 'r1', sourceId: 'n1', targetId: 'ghost_node', direction: 'directed' }];

    const result = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
    expect(result).toContain('n1["Sole Node"]');
    expect(result).not.toContain('ghost_node');
  });

  it('10. Validates structural Mermaid syntax correctly', () => {
    expect(validateMermaidStructure('flowchart TD\n    A["Start"] --> B["End"]')).toBe(true);
    expect(validateMermaidStructure('invalid header\n    A --> B')).toBe(false);
    expect(validateMermaidStructure('flowchart TD\n    A["Unbalanced quote --> B')).toBe(false);
    expect(validateMermaidStructure('flowchart TD\n    A["Unbalanced bracket" --> B')).toBe(false);
    expect(validateMermaidStructure('')).toBe(false);
  });

  it('11. Falls back to structured Markdown when Mermaid compilation structure fails', () => {
    const entities = [
      { id: 'node_a', label: 'Service A' },
      { id: 'node_b', label: 'Service B' },
    ];
    const relations = [
      { id: 'r1', sourceId: 'node_a', targetId: 'node_b', direction: 'directed', label: 'gRPC' },
      { id: 'r2', sourceId: 'node_b', targetId: 'node_a', direction: 'undirected', isAmbiguous: true },
    ];

    const fallback = generateMarkdownFallback(entities, relations);
    expect(fallback).toContain('### Relationships (Text Representation)');
    expect(fallback).toContain('- **Service A** --> [gRPC] **Service B**');
    expect(fallback).toContain('- **Service B** --- **Service A** (inferred / ambiguous)');
  });

  it('12. Architecture diagrams default to LR (left-to-right) orientation', () => {
    const entities = [
      { id: 'client', label: 'Browser Client' },
      { id: 'gateway', label: 'API Gateway' },
    ];
    const relations = [{ id: 'r1', sourceId: 'client', targetId: 'gateway', direction: 'directed' }];

    const result = compileToMermaid({ visualType: 'ARCHITECTURE', entities, relations });
    expect(result).toContain('flowchart LR');
  });

  describe('F-02 Regression Suite — Node ID Collision Avoidance & Safe Allocation', () => {
    it('13. Resolves collision between node-1 and node_1 with unique safe IDs and valid relations', () => {
      const entities = [
        { id: 'node-1', label: 'First Node' },
        { id: 'node_1', label: 'Second Node' },
      ];
      const relations = [
        { id: 'r1', sourceId: 'node-1', targetId: 'node_1', direction: 'directed' },
      ];

      const idMap = allocateSafeNodeIds(entities);
      const id1 = idMap.get('node-1');
      const id2 = idMap.get('node_1');

      expect(id1).not.toBe(id2);
      expect(id1).toBe('node_1');
      expect(id2).toBe('node_1_1');

      const result = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
      expect(result).toContain('node_1["First Node"]');
      expect(result).toContain('node_1_1["Second Node"]');
      expect(result).toContain('node_1 --> node_1_1');
      expect(validateMermaidStructure(result)).toBe(true);
    });

    it('14. Resolves space collision between "a b" and "a_b"', () => {
      const entities = [
        { id: 'a b', label: 'Node with space' },
        { id: 'a_b', label: 'Node with underscore' },
      ];
      const idMap = allocateSafeNodeIds(entities);
      const id1 = idMap.get('a b');
      const id2 = idMap.get('a_b');

      expect(id1).not.toBe(id2);
      expect(id1).toBe('a_b');
      expect(id2).toBe('a_b_1');
    });

    it('15. Sanitizes IDs starting with numbers and handles collisions among them', () => {
      const entities = [
        { id: '123_step', label: 'Step 1' },
        { id: '123-step', label: 'Step 2' },
      ];
      const idMap = allocateSafeNodeIds(entities);
      const id1 = idMap.get('123_step');
      const id2 = idMap.get('123-step');

      expect(id1).toBe('N_123_step');
      expect(id2).toBe('N_123_step_1');
      expect(id1).not.toBe(id2);
    });

    it('16. Sanitizes Unicode characters and allocates unique IDs for non-ASCII entity IDs', () => {
      const entities = [
        { id: '用户_1', label: 'User 1' },
        { id: '用户_2', label: 'User 2' },
        { id: 'café', label: 'Cafe' },
      ];
      const idMap = allocateSafeNodeIds(entities);
      const u1 = idMap.get('用户_1');
      const u2 = idMap.get('用户_2');
      const c1 = idMap.get('café');

      expect(u1).toBe('N____1');
      expect(u2).toBe('N____2');
      expect(c1).toBe('caf_');
      expect(new Set([u1, u2, c1]).size).toBe(3);
    });

    it('17. Sanitizes empty or symbol-only IDs into valid non-empty identifiers without colliding', () => {
      expect(sanitizeNodeId('---')).toBe('N_node');
      expect(sanitizeNodeId('***')).toBe('N_node');
      expect(sanitizeNodeId('')).toBe('N_unknown');
      expect(sanitizeNodeId(null)).toBe('N_unknown');

      const entities = [
        { id: '---', label: 'Dashes' },
        { id: '***', label: 'Stars' },
        { id: '___', label: 'Underscores' },
      ];
      const idMap = allocateSafeNodeIds(entities);
      const d1 = idMap.get('---');
      const d2 = idMap.get('***');
      const d3 = idMap.get('___');

      expect(d1).toBe('N_node');
      expect(d2).toBe('N_node_1');
      expect(d3).toBe('N_node_2');
      expect(new Set([d1, d2, d3]).size).toBe(3);
    });

    it('18. Handles multiple entities normalizing to the exact same base ID', () => {
      const entities = [
        { id: 'alpha-beta', label: 'Dash' },
        { id: 'alpha_beta', label: 'Underscore' },
        { id: 'alpha.beta', label: 'Dot' },
        { id: 'alpha beta', label: 'Space' },
      ];
      const idMap = allocateSafeNodeIds(entities);
      const ids = entities.map((e) => idMap.get(e.id));
      const uniqueIds = new Set(ids);

      expect(uniqueIds.size).toBe(4);
      expect(ids).toEqual(['alpha_beta', 'alpha_beta_1', 'alpha_beta_2', 'alpha_beta_3']);
    });

    it('19. Avoids stealing another entity natural base ID when resolving collisions', () => {
      const entities = [
        { id: 'node-1', label: 'First' },
        { id: 'node_1', label: 'Second' },
        { id: 'node_1_1', label: 'Third with Natural Suffix' },
      ];

      const idMap = allocateSafeNodeIds(entities);
      const id1 = idMap.get('node-1');
      const id2 = idMap.get('node_1');
      const id3 = idMap.get('node_1_1');

      expect(id1).toBe('node_1');
      expect(id2).toBe('node_1_2'); // Skipped node_1_1 because it is a natural base ID
      expect(id3).toBe('node_1_1'); // Kept its natural base ID
      expect(new Set([id1, id2, id3]).size).toBe(3);
    });

    it('20. Accurately routes edges between colliding original IDs in end-to-end compilation', () => {
      const entities = [
        { id: 'node-1', label: 'Source A' },
        { id: 'node_1', label: 'Target B' },
        { id: 'other', label: 'Router' },
      ];
      const relations = [
        { id: 'r1', sourceId: 'other', targetId: 'node-1', direction: 'directed', label: 'to dash' },
        { id: 'r2', sourceId: 'other', targetId: 'node_1', direction: 'directed', label: 'to underscore' },
        { id: 'r3', sourceId: 'node-1', targetId: 'node_1', direction: 'undirected' },
      ];

      const result = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
      expect(result).toContain('other -->|to dash| node_1');
      expect(result).toContain('other -->|to underscore| node_1_1');
      expect(result).toContain('node_1 --- node_1_1');
      expect(validateMermaidStructure(result)).toBe(true);
    });

    it('21. Compiles deterministically and stably across repeated executions with collisions', () => {
      const entities = [
        { id: 'dup-1', label: 'Dup One' },
        { id: 'dup_1', label: 'Dup Two' },
        { id: 'dup.1', label: 'Dup Three' },
      ];
      const relations = [
        { id: 'r1', sourceId: 'dup-1', targetId: 'dup_1', direction: 'directed' },
        { id: 'r2', sourceId: 'dup_1', targetId: 'dup.1', direction: 'directed' },
      ];

      const initial = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
      for (let i = 0; i < 50; i++) {
        const repeated = compileToMermaid({ visualType: 'FLOWCHART', entities, relations });
        expect(repeated).toBe(initial);
      }
    });
  });
});

//
