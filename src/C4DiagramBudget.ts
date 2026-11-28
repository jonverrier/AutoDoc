/**
 * @module C4DiagramBudget
 * Size limits for generated Mermaid C4 diagrams. Computes how many elements and relationships
 * a diagram may have, measures a generated diagram, and runs one regeneration with feedback
 * when the first attempt is too large. Keeps diagrams readable: Mermaid's C4 renderer places
 * shapes in declaration order and does not route lines, so large diagrams become tangled.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { EC4DiagramType } from './DocGenTypes';

/** Element limits by diagram type: base + perSqrtInput × √(inputs), clamped to [min, max]. */
const ELEMENT_LIMITS: Record<EC4DiagramType, { base: number; perSqrtInput: number; min: number; max: number }> = {
   [EC4DiagramType.kComponent]: { base: 3, perSqrtInput: 2, min: 4, max: 12 },
   [EC4DiagramType.kContext]:   { base: 3, perSqrtInput: 1, min: 4, max: 8 }
};

/** Relationships allowed per element. */
const RELATIONSHIPS_PER_ELEMENT = 1.5;

/** Shapes per row passed to Mermaid's UpdateLayoutConfig. */
export const C4_SHAPES_PER_ROW = 3;

/** Mermaid C4 element macros counted towards the element limit (boundaries are not counted). */
const ELEMENT_RE = /^\s*(?:Person|System|SystemDb|SystemQueue|Container|ContainerDb|ContainerQueue|Component|ComponentDb|ComponentQueue)(?:_Ext)?\s*\(/;

/** Mermaid C4 relationship macros. */
const RELATIONSHIP_RE = /^\s*(?:Bi)?Rel(?:_(?:U|D|L|R|Up|Down|Left|Right|Back|Neighbor))?\s*\(/;

/** First fenced Mermaid block in a markdown document. */
const MERMAID_BLOCK_RE = /```mermaid\s*\n([\s\S]*?)```/;

/** Maximum number of elements and relationships for one diagram. */
export interface IDiagramBudget {
   maxElements: number;
   maxRelationships: number;
}

/** Number of elements and relationships in a diagram. */
export interface IDiagramSize {
   elements: number;
   relationships: number;
}

/** Result of generating a diagram document within a budget. */
export interface IBudgetedDiagram {
   /** Final generated document. */
   text: string;
   /** Size of the final diagram, or null when it contains no Mermaid block. */
   size: IDiagramSize | null;
   /** True when a second attempt was made because the first was over budget. */
   retried: boolean;
   /** True when the final diagram is still over budget. */
   overBudget: boolean;
}

/**
 * Returns the size limits for a diagram.
 * @param diagramType - Component or Context
 * @param inputCount - Number of inputs summarised (source files, or subdirectory sections for rollups)
 */
export function computeDiagramBudget(diagramType: EC4DiagramType, inputCount: number): IDiagramBudget {
   const limits = ELEMENT_LIMITS[diagramType];
   const raw = Math.round(limits.base + limits.perSqrtInput * Math.sqrt(Math.max(0, inputCount)));
   const maxElements = Math.min(limits.max, Math.max(limits.min, raw));
   return { maxElements, maxRelationships: Math.ceil(maxElements * RELATIONSHIPS_PER_ELEMENT) };
}

/**
 * Counts elements and relationships in the first Mermaid block of a markdown document.
 * @param markdown - Generated document
 * @returns Size, or null when there is no Mermaid block
 */
export function measureMermaidDiagram(markdown: string): IDiagramSize | null {
   const match = MERMAID_BLOCK_RE.exec(markdown);
   if (!match) return null;
   const lines = match[1].split(/\r?\n/);
   return {
      elements: lines.filter(line => ELEMENT_RE.test(line)).length,
      relationships: lines.filter(line => RELATIONSHIP_RE.test(line)).length
   };
}

/** True when the size is within the budget. */
export function isWithinBudget(size: IDiagramSize, budget: IDiagramBudget): boolean {
   return size.elements <= budget.maxElements && size.relationships <= budget.maxRelationships;
}

/**
 * Feedback for a second attempt when a diagram is over budget.
 * @param size - Size of the rejected diagram
 * @param budget - Limits it exceeded
 */
export function formatBudgetFeedback(size: IDiagramSize, budget: IDiagramBudget): string {
   return `Your previous diagram was too large to read: it had ${size.elements} elements and ` +
      `${size.relationships} relationships, but the limits are ${budget.maxElements} elements and ` +
      `${budget.maxRelationships} relationships. Group related modules into fewer components and ` +
      `keep only the main relationships.`;
}

/**
 * Generates a diagram document, measuring it against the budget and making one more attempt
 * with feedback if the first is too large. The second result is used even if still over budget,
 * unless it has no Mermaid block, in which case the first is kept.
 * @param generate - Produces a document; receives an empty string, or feedback on a second attempt
 * @param budget - Size limits
 */
export async function generateDiagramWithinBudget(
   generate: (revisionNote: string) => Promise<string>,
   budget: IDiagramBudget
): Promise<IBudgetedDiagram> {
   const first = await generate('');
   const firstSize = measureMermaidDiagram(first);
   if (firstSize === null || isWithinBudget(firstSize, budget)) {
      return { text: first, size: firstSize, retried: false, overBudget: false };
   }

   const second = await generate(formatBudgetFeedback(firstSize, budget));
   const secondSize = measureMermaidDiagram(second);
   if (secondSize === null) {
      // A retry with no diagram at all is worse than an over-budget one: keep the first.
      return { text: first, size: firstSize, retried: true, overBudget: true };
   }
   return {
      text: second,
      size: secondSize,
      retried: true,
      overBudget: !isWithinBudget(secondSize, budget)
   };
}
