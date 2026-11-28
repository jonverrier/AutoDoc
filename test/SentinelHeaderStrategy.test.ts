/**
 * @module SentinelHeaderStrategy.test
 * Unit tests for SentinelHeaderStrategy and HeaderStrategyFactory. Pure text transforms; no I/O or LLM.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';

import { InvalidParameterError } from '@jonverrier/prompt-repository';
import { EHeaderStyle, ETimeWindow, IDocGenOptions } from '../src/DocGenTypes';
import { EHeaderStaleReason } from '../src/ModuleHeaderStrategy';
import { SentinelHeaderStrategy, findSentinelInsertionPoint } from '../src/SentinelHeaderStrategy';
import { HeaderStrategyFactory } from '../src/HeaderStrategyFactory';
import { JsDocHeaderStrategy } from '../src/JsDocHeaderStrategy';
import { moduleHeaderCommentPromptId } from '../src/PromptIds';
import { SENTINEL_CLOSE } from '../src/ModuleHeaderExtract';
import { makeTestDocGenOptions } from './testDocGenOptions';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SAMPLE_SOURCE = `// Copyright (c) 2025, 2026 Jon Verrier
import { something } from 'somewhere';
export class MyClass {}
`;

function makeSentinelSource(dateStr: string, comment = 'Old summary.'): string {
   return [
      `// ===Start StrongAI Generated Comment (${dateStr})===`,
      `// ${comment}`,
      SENTINEL_CLOSE,
      SAMPLE_SOURCE
   ].join('\n');
}

// jobStartedAt = 2025-01-15 (from makeTestDocGenOptions)
function makeOptions(timeWindow: ETimeWindow): IDocGenOptions {
   return makeTestDocGenOptions({ timeWindow });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SentinelHeaderStrategy', () => {
   const strategy = new SentinelHeaderStrategy();

   it('identifies itself as the sentinel style using the module header prompt', () => {
      expect(strategy.style).toBe(EHeaderStyle.kSentinel);
      expect(strategy.promptId).toBe(moduleHeaderCommentPromptId);
   });

   describe('staleReason', () => {
      it('returns kMissing when no sentinel is present', () => {
         expect(strategy.staleReason(SAMPLE_SOURCE, makeOptions(ETimeWindow.kOneWeek))).toBe(EHeaderStaleReason.kMissing);
      });

      it('returns kMissing when the sentinel date is malformed', () => {
         expect(strategy.staleReason(makeSentinelSource('20251399'), makeOptions(ETimeWindow.kOneWeek)))
            .toBe(EHeaderStaleReason.kMissing);
      });

      it.each([
         // [header date, window, expected]
         ['20250101', ETimeWindow.kOneWeek,   EHeaderStaleReason.kExpired], // 14 days > 7
         ['20250112', ETimeWindow.kOneWeek,   null],                        // 3 days < 7
         ['20241226', ETimeWindow.kTwoWeeks,  EHeaderStaleReason.kExpired], // 20 days > 14
         ['20250105', ETimeWindow.kTwoWeeks,  null],                        // 10 days < 14
         ['20241215', ETimeWindow.kOneMonth,  EHeaderStaleReason.kExpired], // 31 days > 30
         ['20241226', ETimeWindow.kOneMonth,  null]                         // 20 days < 30
      ])('header dated %s with %s → %s', (dateStr, window, expected) => {
         expect(strategy.staleReason(makeSentinelSource(dateStr), makeOptions(window))).toBe(expected);
      });
   });

   describe('extractHeader and extractHeaderDate', () => {
      it('returns the sentinel block and its date', () => {
         const source = makeSentinelSource('20250110');
         const header = strategy.extractHeader(source);
         expect(header).toContain('// Old summary.');
         expect(header).not.toContain('export class MyClass');
         expect(strategy.extractHeaderDate(source)).toEqual(new Date(2025, 0, 10));
      });

      it('falls back to full source and null date when no sentinel is present', () => {
         expect(strategy.extractHeader(SAMPLE_SOURCE)).toBe(SAMPLE_SOURCE);
         expect(strategy.extractHeaderDate(SAMPLE_SOURCE)).toBeNull();
      });
   });

   describe('buildPromptParameters', () => {
      it('passes the module source and word count', () => {
         expect(strategy.buildPromptParameters(SAMPLE_SOURCE, 150)).toEqual({
            moduleSource: SAMPLE_SOURCE,
            wordCount: '150'
         });
      });
   });

   describe('applyHeader', () => {
      const jobStartedAt = new Date(2025, 0, 15);

      it('inserts a dated sentinel block after the copyright line', () => {
         const result = strategy.applyHeader(SAMPLE_SOURCE, 'Line one\nLine two', jobStartedAt, '/root/Example.ts');
         expect(result.warnings).toEqual([]);
         const updated = result.source;
         expect(updated).toBe([
            '// Copyright (c) 2025, 2026 Jon Verrier',
            '',
            '// ===Start StrongAI Generated Comment (20250115)===',
            '// Line one',
            '// Line two',
            SENTINEL_CLOSE,
            '',
            "import { something } from 'somewhere';",
            'export class MyClass {}',
            ''
         ].join('\n'));
      });

      it('replaces an existing block rather than adding a second one', () => {
         const updated = strategy.applyHeader(makeSentinelSource('20240101'), 'New summary.', jobStartedAt, '/root/Example.ts').source!;
         expect(updated).not.toContain('Old summary.');
         expect(updated).toContain('// New summary.');
         expect(updated.match(/===Start StrongAI Generated Comment/g)).toHaveLength(1);
         expect(strategy.extractHeaderDate(updated)).toEqual(jobStartedAt);
      });
   });

   it('takes plain text output (no schema) with a 150-word target', () => {
      expect(strategy.outputSchema).toBeNull();
      expect(strategy.targetWordCount).toBe(150);
   });

   it.each([[''], ['   '], [null], [{ description: 'json' }]])('reports unusable LLM output %p without changing the file', (output: unknown) => {
      const result = strategy.applyHeader(SAMPLE_SOURCE, output, new Date(2025, 0, 15), '/root/Example.ts');
      expect(result.source).toBeNull();
      expect(result.warnings).toHaveLength(1);
   });

   describe('findSentinelInsertionPoint', () => {
      it('returns 0 when there is no shebang, @module block or copyright', () => {
         expect(findSentinelInsertionPoint('export const x = 1;\n')).toBe(0);
      });

      it('inserts after the later of the @module block and copyright line', () => {
         const source = '/**\n * @module X\n */\n// Copyright (c) 2025\nexport {};\n';
         expect(source.substring(findSentinelInsertionPoint(source))).toBe('export {};\n');
      });

      it('inserts after a shebang when nothing else is present', () => {
         const source = '#!/usr/bin/env node\nmain();\n';
         expect(source.substring(findSentinelInsertionPoint(source))).toBe('main();\n');
      });
   });
});

describe('HeaderStrategyFactory', () => {
   it('creates a SentinelHeaderStrategy for kSentinel', () => {
      expect(HeaderStrategyFactory.create(EHeaderStyle.kSentinel)).toBeInstanceOf(SentinelHeaderStrategy);
   });

   it('creates a JsDocHeaderStrategy for kJsDoc', () => {
      expect(HeaderStrategyFactory.create(EHeaderStyle.kJsDoc)).toBeInstanceOf(JsDocHeaderStrategy);
   });

   it('rejects an unknown style', () => {
      expect(() => HeaderStrategyFactory.create('kUnknown' as EHeaderStyle)).toThrow(InvalidParameterError);
   });
});
