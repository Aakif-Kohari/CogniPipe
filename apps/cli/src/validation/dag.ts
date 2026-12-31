/**
 * @module dag
 *
 * Pure DAG (Directed Acyclic Graph) utilities for CogniPipe workflow validation.
 * No I/O, no side effects — all functions are pure and independently testable.
 */

/** Minimal shape every DAG utility operates on — a step name plus its dependency names. */
export interface DagStep {
  name: string;
  dependsOn?: string[];
}

/** Three-colour marking used by {@link detectCycles}'s DFS. */
type Color = 'WHITE' | 'GRAY' | 'BLACK';

/** One frame of the explicit DFS stack used by {@link detectCycles}. */
interface DfsFrame {
  /** Name of the step this frame is visiting. */
  name: string;
  /** Index into this step's `dependsOn` array of the next dependency to visit. */
  depIndex: number;
}

/**
 * Detects cycles in a workflow's dependsOn graph using iterative DFS
 * (three-colour marking: WHITE=unseen, GRAY=in-progress, BLACK=complete).
 *
 * @param steps - Array of step objects with `name` and optional `dependsOn`.
 * @returns An array of cycle description strings. Empty array means no cycles.
 *
 * @example
 * ```typescript
 * detectCycles([
 *   { name: 'a', dependsOn: ['b'] },
 *   { name: 'b', dependsOn: ['a'] },  // cycle: a → b → a
 * ]);
 * // → ['Circular dependency: a → b → a']
 * ```
 */
export function detectCycles(steps: Array<{ name: string; dependsOn?: string[] }>): string[] {
  const stepNames = new Set(steps.map(step => step.name));
  const stepByName = new Map(steps.map(step => [step.name, step]));
  const colors = new Map<string, Color>();
  for (const step of steps) {
    colors.set(step.name, 'WHITE');
  }

  const cycles: string[] = [];

  for (const root of steps) {
    if (colors.get(root.name) !== 'WHITE') {
      continue;
    }

    colors.set(root.name, 'GRAY');
    const stack: DfsFrame[] = [{ name: root.name, depIndex: 0 }];
    const activePath: string[] = [root.name];
    const pathIndex = new Map<string, number>([[root.name, 0]]);

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      /* istanbul ignore if -- stack is only popped after a non-empty check */
      if (!frame) {
        break;
      }

      const currentStep = stepByName.get(frame.name);
      const deps = currentStep?.dependsOn ?? [];

      if (frame.depIndex >= deps.length) {
        // All dependencies visited — this step is fully processed.
        colors.set(frame.name, 'BLACK');
        stack.pop();
        activePath.pop();
        pathIndex.delete(frame.name);
        continue;
      }

      const dep = deps[frame.depIndex];
      frame.depIndex += 1;

      // Dangling reference — validateDependsOnReferences() is responsible for reporting this.
      if (dep === undefined || !stepNames.has(dep)) {
        continue;
      }

      const depColor = colors.get(dep);

      if (depColor === 'GRAY') {
        // Found a back-edge into a node still on the current path — that's a cycle.
        const cycleStart =
          pathIndex.get(dep) ??
          /* istanbul ignore next -- GRAY nodes are always on the active path */ 0;
        const cyclePath = activePath.slice(cycleStart).concat(dep);
        cycles.push(`Circular dependency: ${cyclePath.join(' → ')}`);
        continue;
      }

      if (depColor === 'WHITE') {
        colors.set(dep, 'GRAY');
        stack.push({ name: dep, depIndex: 0 });
        pathIndex.set(dep, activePath.length);
        activePath.push(dep);
      }

      // BLACK: already fully explored via another path — nothing to do.
    }
  }

  return cycles;
}

/**
 * Validates that every step name listed in any `dependsOn` array
 * exists as an actual step name in the workflow.
 *
 * @returns An array of error strings. Empty means all references are valid.
 *
 * @example
 * ```typescript
 * validateDependsOnReferences([
 *   { name: 'step-a', dependsOn: ['does-not-exist'] },
 * ]);
 * // → ['Step "step-a" depends on "does-not-exist" which is not defined in this workflow.']
 * ```
 */
export function validateDependsOnReferences(
  steps: Array<{ name: string; dependsOn?: string[] }>,
): string[] {
  const stepNames = new Set(steps.map(step => step.name));
  const errors: string[] = [];

  for (const step of steps) {
    for (const dep of step.dependsOn ?? []) {
      if (!stepNames.has(dep)) {
        errors.push(
          `Step "${step.name}" depends on "${dep}" which is not defined in this workflow.`,
        );
      }
    }
  }

  return errors;
}

/**
 * Produces the topological sort order (Kahn's algorithm) of steps,
 * respecting `dependsOn` dependencies. Steps without dependencies come first.
 * Assumes no cycles — call detectCycles() first.
 *
 * Dangling `dependsOn` references (names not present in `steps`) are ignored here;
 * validateDependsOnReferences() is responsible for reporting those separately.
 *
 * @returns Step names in the order they would be executed, or null if the
 *   graph has a cycle (call detectCycles() for details in that case).
 */
export function topologicalSort(
  steps: Array<{ name: string; dependsOn?: string[] }>,
): string[] | null {
  const stepNames = new Set(steps.map(step => step.name));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const step of steps) {
    inDegree.set(step.name, 0);
    dependents.set(step.name, []);
  }

  for (const step of steps) {
    for (const dep of step.dependsOn ?? []) {
      if (!stepNames.has(dep)) {
        continue;
      }
      // inDegree is initialized for every step name above, so get() is never undefined
      inDegree.set(step.name, inDegree.get(step.name)! + 1);
      // dependents is initialized for every step name, and `dep` is guaranteed to be
      // in stepNames due to the guard above, so get() is never undefined
      dependents.get(dep)!.push(step.name);
    }
  }

  const queue: string[] = [];
  for (const step of steps) {
    if (inDegree.get(step.name) === 0) {
      queue.push(step.name);
    }
  }

  const result: string[] = [];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head] as string;
    head += 1;

    result.push(current);

    // dependents is initialized for every step name, so get() never returns undefined
    for (const dependent of dependents.get(current)!) {
      const nextDegree = inDegree.get(dependent)! - 1;
      inDegree.set(dependent, nextDegree);
      if (nextDegree === 0) {
        queue.push(dependent);
      }
    }
  }

  return result.length === steps.length ? result : null;
}

/** Matches `{{ expression }}` tokens. Same ReDoS-safe shape as core's interpolation engine. */
const TOKEN_PATTERN = /{{([^{}]+)}}/g;

/**
 * Recursively collects every string leaf in a config value. Tracks visited
 * containers so cyclic values cannot overflow the stack — YAML anchors can
 * produce cycles (js-yaml registers the anchor before composing children) and
 * the schema's z.unknown() values preserve them. `cognipipe test` must survive
 * untrusted workflow files.
 */
function collectStrings(value: unknown, out: string[], seen = new Set<object>()): void {
  if (typeof value === 'string') {
    out.push(value);
  } else if (value !== null && typeof value === 'object') {
    if (seen.has(value)) return;
    seen.add(value);
    const children = Array.isArray(value) ? value : Object.values(value);
    for (const child of children) collectStrings(child, out, seen);
  }
}

/**
 * Extracts the step name from a `steps` reference, using the same normalisation
 * as core's resolveDotPath: `[n]` becomes `.n` and empty segments are dropped,
 * so `steps..a.output` references step `a` exactly as the engine resolves it.
 * Returns null for non-steps expressions and for segments that cannot be a
 * valid step name.
 */
function referencedStepName(expression: string): string | null {
  const segments = expression
    .trim()
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(segment => segment.length > 0);
  if (segments[0] !== 'steps' || segments[1] === undefined) return null;
  return /^[a-z][a-z0-9_-]*$/.test(segments[1]) ? segments[1] : null;
}

/**
 * Lists the steps a config string reads: each `{{ steps.<name> }}` token, or the string itself
 * when it is a bare path to a defined step, such as node-transform's `inputPath`.
 */
function readsFrom(text: string, byName: ReadonlyMap<string, unknown>): string[] {
  const tokens = [...text.matchAll(TOKEN_PATTERN)];
  if (tokens.length > 0) {
    // TOKEN_PATTERN's capture group is mandatory, so match[1] is always defined.
    return tokens.map(match => referencedStepName(match[1]!)).filter(name => name !== null);
  }
  // Only a defined step counts, so that unrelated text such as "steps.txt" is not reported.
  const name = /\s/.test(text) ? null : referencedStepName(text);
  return name !== null && byName.has(name) ? [name] : [];
}

/**
 * Validates that every `{{ steps.<name>... }}` reference in a step's config is
 * ordered by dependsOn: the referenced step must be in the step's transitive
 * dependency closure. Also flags references to unknown steps and self-references.
 * Path parsing mirrors the engine's interpolation semantics (empty segments are
 * dropped, `[n]` becomes `.n`). A config value that is itself a path to a defined
 * step is checked too. Cycle-safe in both the config walk and the
 * closure walk (dependsOn cycles are reported by detectCycles).
 */
export function validateContextReferences(
  steps: Array<{ name: string; dependsOn?: string[]; config?: Record<string, unknown> }>,
): string[] {
  const byName = new Map(steps.map(step => [step.name, step]));
  const errors: string[] = [];

  for (const step of steps) {
    const allowed = new Set<string>();
    const stack = [...(step.dependsOn ?? [])];
    while (stack.length > 0) {
      // The while condition guarantees pop() returns a value — same invariant as detectCycles' frame guard.
      const dep = stack.pop()!;
      if (allowed.has(dep)) continue;
      allowed.add(dep);
      const depStep = byName.get(dep);
      if (depStep) stack.push(...(depStep.dependsOn ?? []));
    }

    const strings: string[] = [];
    collectStrings(step.config ?? {}, strings);

    const reported = new Set<string>();
    for (const text of strings) {
      for (const ref of readsFrom(text, byName)) {
        if (reported.has(ref)) continue;
        if (ref === step.name) {
          reported.add(ref);
          errors.push(
            `Step "${step.name}" references its own output, which does not exist until the step completes.`,
          );
        } else if (!byName.has(ref)) {
          reported.add(ref);
          errors.push(
            `Step "${step.name}" references "${ref}", which is not a step in this workflow.`,
          );
        } else if (!allowed.has(ref)) {
          reported.add(ref);
          errors.push(
            `Step "${step.name}" reads output of "${ref}" but does not depend on it. Add "${ref}" to its dependsOn (directly or via another step).`,
          );
        }
      }
    }
  }

  return errors;
}
