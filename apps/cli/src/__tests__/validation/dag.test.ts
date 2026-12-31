import { describe, expect, it } from '@jest/globals';
import {
  detectCycles,
  topologicalSort,
  validateDependsOnReferences,
  validateContextReferences,
} from '../../validation/dag.ts';

describe('detectCycles', () => {
  it('returns no cycles for a linear chain (A → B → C)', () => {
    const cycles = detectCycles([
      { name: 'A', dependsOn: [] },
      { name: 'B', dependsOn: ['A'] },
      { name: 'C', dependsOn: ['B'] },
    ]);
    expect(cycles).toEqual([]);
  });

  it('returns no cycles for a diamond (A→B, A→C, B→D, C→D)', () => {
    const cycles = detectCycles([
      { name: 'A', dependsOn: [] },
      { name: 'B', dependsOn: ['A'] },
      { name: 'C', dependsOn: ['A'] },
      { name: 'D', dependsOn: ['B', 'C'] },
    ]);
    expect(cycles).toEqual([]);
  });

  it('returns no cycles for a single step with no dependsOn', () => {
    const cycles = detectCycles([{ name: 'A' }]);
    expect(cycles).toEqual([]);
  });

  it('detects a direct cycle (A→B, B→A) naming both steps', () => {
    const cycles = detectCycles([
      { name: 'a', dependsOn: ['b'] },
      { name: 'b', dependsOn: ['a'] },
    ]);
    expect(cycles).toEqual(['Circular dependency: a → b → a']);
  });

  it('detects a transitive cycle (A→B, B→C, C→A) naming all three steps', () => {
    const cycles = detectCycles([
      { name: 'A', dependsOn: ['B'] },
      { name: 'B', dependsOn: ['C'] },
      { name: 'C', dependsOn: ['A'] },
    ]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toContain('A');
    expect(cycles[0]).toContain('B');
    expect(cycles[0]).toContain('C');
  });

  it('detects a self-dependency (A→A)', () => {
    const cycles = detectCycles([{ name: 'A', dependsOn: ['A'] }]);
    expect(cycles).toEqual(['Circular dependency: A → A']);
  });

  it('ignores dangling dependsOn references (reported separately by validateDependsOnReferences)', () => {
    const cycles = detectCycles([{ name: 'A', dependsOn: ['does-not-exist'] }]);
    expect(cycles).toEqual([]);
  });

  it('does not re-report a step already fully explored via another path', () => {
    const cycles = detectCycles([
      { name: 'A' },
      { name: 'B', dependsOn: ['A'] },
      { name: 'C', dependsOn: ['A'] },
      { name: 'D', dependsOn: ['B', 'C'] },
    ]);
    expect(cycles).toEqual([]);
  });

  it('handles a 20,000-step deep chain without quadratic path copying', () => {
    const N = 20_000;
    const steps = Array.from({ length: N }, (_, i) => ({
      name: `s${i}`,
      dependsOn: i === N - 1 ? [] : [`s${i + 1}`],
    }));
    const start = Date.now();
    expect(detectCycles(steps)).toEqual([]);
    expect(Date.now() - start).toBeLessThan(10000);
  }, 15000);
});

describe('validateDependsOnReferences', () => {
  it('returns no errors when all references are valid', () => {
    const errors = validateDependsOnReferences([
      { name: 'a', dependsOn: [] },
      { name: 'b', dependsOn: ['a'] },
    ]);
    expect(errors).toEqual([]);
  });

  it('returns no errors when no step has dependsOn', () => {
    const errors = validateDependsOnReferences([{ name: 'a' }, { name: 'b' }]);
    expect(errors).toEqual([]);
  });

  it('reports a reference to a non-existent step, naming source and missing dep', () => {
    const errors = validateDependsOnReferences([{ name: 'step-a', dependsOn: ['does-not-exist'] }]);
    expect(errors).toEqual([
      'Step "step-a" depends on "does-not-exist" which is not defined in this workflow.',
    ]);
  });

  it('reports one error per invalid reference', () => {
    const errors = validateDependsOnReferences([
      { name: 'step-a', dependsOn: ['missing-1', 'missing-2'] },
    ]);
    expect(errors).toHaveLength(2);
  });
});

describe('topologicalSort', () => {
  it('orders a linear chain A→B→C as [A, B, C]', () => {
    const order = topologicalSort([
      { name: 'A' },
      { name: 'B', dependsOn: ['A'] },
      { name: 'C', dependsOn: ['B'] },
    ]);
    expect(order).toEqual(['A', 'B', 'C']);
  });

  it('places independent diamond branches before their shared dependent', () => {
    const order = topologicalSort([
      { name: 'A' },
      { name: 'B', dependsOn: ['A'] },
      { name: 'C', dependsOn: ['A'] },
      { name: 'D', dependsOn: ['B', 'C'] },
    ]);
    expect(order).not.toBeNull();
    const positions = new Map((order ?? []).map((name, index) => [name, index]));
    expect(positions.get('A')).toBeLessThan(positions.get('B') as number);
    expect(positions.get('A')).toBeLessThan(positions.get('C') as number);
    expect(positions.get('B')).toBeLessThan(positions.get('D') as number);
    expect(positions.get('C')).toBeLessThan(positions.get('D') as number);
  });

  it('places a step with no dependsOn before steps that depend on it', () => {
    const order = topologicalSort([{ name: 'B', dependsOn: ['A'] }, { name: 'A' }]);
    expect(order).toEqual(['A', 'B']);
  });

  it('returns null when the graph has a cycle', () => {
    const order = topologicalSort([
      { name: 'a', dependsOn: ['b'] },
      { name: 'b', dependsOn: ['a'] },
    ]);
    expect(order).toBeNull();
  });

  it('ignores dangling dependsOn references and returns a valid order', () => {
    const order = topologicalSort([
      { name: 'a', dependsOn: ['missing-step'] }, // Dangling reference
      { name: 'b', dependsOn: ['a'] },
    ]);
    expect(order).toEqual(['a', 'b']);
  });
});

describe('validateContextReferences', () => {
  it('returns no errors when a step reads a direct dependency', () => {
    const errors = validateContextReferences([
      { name: 'a', config: { url: 'https://example.com' } },
      { name: 'b', dependsOn: ['a'], config: { body: '{{ steps.a.output.body }}' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('accepts a transitive dependency (A → B → C may read A)', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', dependsOn: ['a'] },
      { name: 'c', dependsOn: ['b'], config: { x: '{{ steps.a.output.value }}' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('flags a read without dependsOn, naming both steps and the fix', () => {
    const errors = validateContextReferences([
      { name: 'fetch-fact' },
      { name: 'send-fact', config: { body: '{{ steps.fetch-fact.output.body.fact }}' } },
    ]);
    expect(errors).toEqual([
      'Step "send-fact" reads output of "fetch-fact" but does not depend on it. Add "fetch-fact" to its dependsOn (directly or via another step).',
    ]);
  });

  it('flags a reference to a step that does not exist', () => {
    const errors = validateContextReferences([
      { name: 'a', config: { x: '{{ steps.ghost.output.value }}' } },
    ]);
    expect(errors).toEqual(['Step "a" references "ghost", which is not a step in this workflow.']);
  });

  it('flags a self-reference', () => {
    const errors = validateContextReferences([
      { name: 'a', config: { x: '{{ steps.a.output.value }}' } },
    ]);
    expect(errors).toEqual([
      'Step "a" references its own output, which does not exist until the step completes.',
    ]);
  });

  it('ignores tokens that are not steps references, and plain strings', () => {
    const errors = validateContextReferences([
      { name: 'a', config: { x: '{{ trigger.payload }}', y: 'plain text' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('scans strings inside nested objects and arrays', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', config: { headers: { auth: ['{{ steps.a.output.token }}'] } } },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('does not depend on it');
  });

  it('returns no errors when no step has a config', () => {
    expect(validateContextReferences([{ name: 'a' }, { name: 'b', dependsOn: ['a'] }])).toEqual([]);
  });

  it('reports each unordered reference once even when used twice', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', config: { x: '{{ steps.a.output.one }}', y: '{{ steps.a.output.two }}' } },
    ]);
    expect(errors).toHaveLength(1);
  });

  it('supports hyphenated step names and bracket notation', () => {
    const errors = validateContextReferences([
      { name: 'fetch-issues' },
      {
        name: 'b',
        dependsOn: ['fetch-issues'],
        config: { x: '{{ steps.fetch-issues.output.items[0].name }}' },
      },
    ]);
    expect(errors).toEqual([]);
  });

  it('terminates on a cyclic dependsOn graph (cycles are reported by detectCycles)', () => {
    const errors = validateContextReferences([
      { name: 'a', dependsOn: ['b'], config: { x: '{{ steps.b.output.v }}' } },
      { name: 'b', dependsOn: ['a'], config: { x: '{{ steps.a.output.v }}' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('ignores non-string config leaves (numbers, booleans, null) while still scanning strings', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      {
        name: 'b',
        config: { count: 3, enabled: true, nothing: null, body: '{{ steps.a.output.x }}' },
      },
    ]);
    expect(errors).toEqual([
      'Step "b" reads output of "a" but does not depend on it. Add "a" to its dependsOn (directly or via another step).',
    ]);
  });

  it('ignores a steps. token with no valid step name after the prefix', () => {
    const errors = validateContextReferences([
      { name: 'a', config: { x: '{{ steps. }}', y: '{{ steps.9bad.output }}' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('terminates when dependsOn names a step that does not exist', () => {
    const errors = validateContextReferences([
      { name: 'a', dependsOn: ['ghost'], config: { x: '{{ steps.ghost.output.v }}' } },
    ]);
    expect(errors).toEqual(['Step "a" references "ghost", which is not a step in this workflow.']);
  });

  it('flags a reference with empty path segments (steps..a) exactly as the engine resolves it', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', config: { x: '{{ steps..a.output.body }}' } },
    ]);
    expect(errors).toEqual([
      'Step "b" reads output of "a" but does not depend on it. Add "a" to its dependsOn (directly or via another step).',
    ]);
  });

  it('accepts an empty-segment reference when dependsOn declares the producer', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', dependsOn: ['a'], config: { x: '{{ steps..a.output.body }}' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('still extracts the step name when bracket notation follows it directly', () => {
    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', config: { x: '{{ steps.a[0].x }}' } },
    ]);
    expect(errors).toEqual([
      'Step "b" reads output of "a" but does not depend on it. Add "a" to its dependsOn (directly or via another step).',
    ]);
  });

  it('ignores a bare steps token with no step name', () => {
    const errors = validateContextReferences([{ name: 'a', config: { x: '{{ steps }}' } }]);
    expect(errors).toEqual([]);
  });

  it('terminates on cyclic config values (YAML anchors can create cycles)', () => {
    const cyclicObject: Record<string, unknown> = { body: '{{ steps.a.output.x }}' };
    cyclicObject['self'] = cyclicObject;
    const cyclicArray: unknown[] = ['{{ steps.a.output.x }}'];
    cyclicArray.push(cyclicArray);

    const errors = validateContextReferences([
      { name: 'a' },
      { name: 'b', config: { obj: cyclicObject, arr: cyclicArray } },
    ]);
    expect(errors).toEqual([
      'Step "b" reads output of "a" but does not depend on it. Add "a" to its dependsOn (directly or via another step).',
    ]);
  });
});

describe('validateContextReferences with bare paths', () => {
  const check = (value: string, dependsOn: string[] = []) =>
    validateContextReferences([
      { name: 'src' },
      { name: 't', dependsOn, config: { inputPath: value } },
    ]);

  it.each(['steps.src.output.body', 'steps.src'])('requires dependsOn for %j', value => {
    expect(check(value)).toEqual([expect.stringContaining('does not depend on it')]);
    expect(check(value, ['src'])).toEqual([]);
  });

  it.each(['steps.txt', 'steps.src is the source', 'see steps.src.output', 'trigger.body'])(
    'ignores %j',
    value => {
      expect(check(value)).toEqual([]);
    },
  );

  it('reports a step that reads its own output', () => {
    expect(
      validateContextReferences([{ name: 'a', config: { inputPath: 'steps.a.output' } }]),
    ).toEqual([expect.stringContaining('references its own output')]);
  });
});
