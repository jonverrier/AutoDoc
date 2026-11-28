/**
 * @module C4DiagramBudget.test
 * Unit tests for diagram size limits, Mermaid measurement and the single over-budget retry.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';
import sinon from 'sinon';

import { EC4DiagramType } from '../src/DocGenTypes';
import {
   computeDiagramBudget,
   formatBudgetFeedback,
   generateDiagramWithinBudget,
   isWithinBudget,
   measureMermaidDiagram
} from '../src/C4DiagramBudget';

/** Builds a document whose Mermaid block has the given numbers of components and relationships. */
function makeDiagram(elements: number, relationships: number): string {
   const lines = ['C4Component', '   title Example', '   Container_Boundary(b, "Boundary") {'];
   for (let i = 0; i < elements; i++) {
      lines.push(`      Component(c${i}, "C${i}", "TS", "Part ${i}")`);
   }
   lines.push('   }');
   for (let i = 0; i < relationships; i++) {
      lines.push(`   Rel(c0, c${i % Math.max(1, elements)}, "uses")`);
   }
   return `Overview.\n\n\`\`\`mermaid\n${lines.join('\n')}\n\`\`\`\n\nNotes.`;
}

describe('C4DiagramBudget', () => {
   describe('computeDiagramBudget', () => {
      it.each([
         [EC4DiagramType.kComponent, 0, 4],
         [EC4DiagramType.kComponent, 1, 5],
         [EC4DiagramType.kComponent, 4, 7],
         [EC4DiagramType.kComponent, 17, 11],
         [EC4DiagramType.kComponent, 200, 12],
         [EC4DiagramType.kContext, 0, 4],
         [EC4DiagramType.kContext, 17, 7],
         [EC4DiagramType.kContext, 200, 8]
      ])('%s with %d inputs allows %d elements', (type, inputs, expected) => {
         const budget = computeDiagramBudget(type, inputs);
         expect(budget.maxElements).toBe(expected);
         expect(budget.maxRelationships).toBe(Math.ceil(expected * 1.5));
      });
   });

   describe('measureMermaidDiagram', () => {
      it('counts element and relationship macros, not boundaries, titles or comments', () => {
         const doc = [
            '```mermaid',
            'C4Context',
            '    title System',
            '    UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")',
            '    %% Component(commented, "x") is a comment',
            '    Person(user, "User")',
            '    Person_Ext(admin, "Admin")',
            '    Enterprise_Boundary(e, "Org") {',
            '      System(app, "App")',
            '      SystemDb(db, "DB")',
            '      ContainerQueue_Ext(q, "Queue")',
            '    }',
            '    System_Ext(llm, "LLM")',
            '    Rel(user, app, "uses")',
            '    BiRel(app, db, "reads")',
            '    Rel_D(app, llm, "calls")',
            '    UpdateRelStyle(user, app, $offsetY="-10")',
            '```'
         ].join('\n');
         expect(measureMermaidDiagram(doc)).toEqual({ elements: 6, relationships: 3 });
      });

      it('returns null without a Mermaid block', () => {
         expect(measureMermaidDiagram('Just prose.')).toBeNull();
      });

      it('handles CRLF line endings', () => {
         expect(measureMermaidDiagram(makeDiagram(3, 2).replace(/\n/g, '\r\n'))).toEqual({ elements: 3, relationships: 2 });
      });
   });

   describe('isWithinBudget and formatBudgetFeedback', () => {
      const budget = { maxElements: 5, maxRelationships: 8 };

      it('accepts a diagram at the limits and rejects one over either limit', () => {
         expect(isWithinBudget({ elements: 5, relationships: 8 }, budget)).toBe(true);
         expect(isWithinBudget({ elements: 6, relationships: 1 }, budget)).toBe(false);
         expect(isWithinBudget({ elements: 1, relationships: 9 }, budget)).toBe(false);
      });

      it('states the actual size and the limits', () => {
         const text = formatBudgetFeedback({ elements: 22, relationships: 50 }, budget);
         expect(text).toContain('22 elements');
         expect(text).toContain('50 relationships');
         expect(text).toContain('5 elements and 8 relationships');
      });
   });

   describe('generateDiagramWithinBudget', () => {
      const budget = { maxElements: 5, maxRelationships: 8 };

      it('makes one call when the first diagram fits', async () => {
         const generate = sinon.stub().resolves(makeDiagram(4, 5));
         const result = await generateDiagramWithinBudget(generate, budget);
         expect(generate.callCount).toBe(1);
         expect(generate.firstCall.args[0]).toBe('');
         expect(result).toMatchObject({ retried: false, overBudget: false, size: { elements: 4, relationships: 5 } });
      });

      it('retries once with feedback when the first diagram is too large, and uses the second', async () => {
         const generate = sinon.stub();
         generate.onFirstCall().resolves(makeDiagram(20, 40));
         generate.onSecondCall().resolves(makeDiagram(5, 7));
         const result = await generateDiagramWithinBudget(generate, budget);

         expect(generate.callCount).toBe(2);
         expect(generate.secondCall.args[0]).toContain('20 elements');
         expect(result.text).toBe(makeDiagram(5, 7));
         expect(result).toMatchObject({ retried: true, overBudget: false });
      });

      it('reports over budget when the retry is still too large, and does not retry again', async () => {
         const generate = sinon.stub();
         generate.onFirstCall().resolves(makeDiagram(20, 40));
         generate.onSecondCall().resolves(makeDiagram(9, 12));
         const result = await generateDiagramWithinBudget(generate, budget);

         expect(generate.callCount).toBe(2);
         expect(result.text).toBe(makeDiagram(9, 12));
         expect(result).toMatchObject({ retried: true, overBudget: true, size: { elements: 9, relationships: 12 } });
      });

      it('keeps the first diagram when the retry has no Mermaid block', async () => {
         const generate = sinon.stub();
         generate.onFirstCall().resolves(makeDiagram(20, 40));
         generate.onSecondCall().resolves('No diagram this time.');
         const result = await generateDiagramWithinBudget(generate, budget);

         expect(result.text).toBe(makeDiagram(20, 40));
         expect(result).toMatchObject({ retried: true, overBudget: true });
      });

      it('does not retry when the output has no Mermaid block', async () => {
         const generate = sinon.stub().resolves('Prose only.');
         const result = await generateDiagramWithinBudget(generate, budget);
         expect(generate.callCount).toBe(1);
         expect(result).toMatchObject({ size: null, retried: false, overBudget: false });
      });
   });
});
