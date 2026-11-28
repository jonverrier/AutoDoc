/**
 * @module JsDocHeaderStrategy.test
 * Unit tests for JsDocHeaderStrategy: staleness, prompt parameters, output validation and write-back.
 * Pure text; no I/O or LLM.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';

import { EHeaderStyle, ETimeWindow } from '../src/DocGenTypes';
import { EHeaderStaleReason } from '../src/ModuleHeaderStrategy';
import {
   JSDOC_OUTPUT_SCHEMA,
   JsDocHeaderStrategy,
   MAX_REQUIRES_ENTRIES
} from '../src/JsDocHeaderStrategy';
import { AUTODOC_TAG, EDescriptionOwner, findModuleJsDoc } from '../src/JsDocHeaderExtract';
import { SENTINEL_CLOSE, SENTINEL_OPEN_PREFIX, SENTINEL_OPEN_SUFFIX } from '../src/ModuleHeaderExtract';
import { moduleHeaderJsDocPromptId } from '../src/PromptIds';
import { makeTestDocGenOptions } from './testDocGenOptions';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FILE_PATH = '/root/src/WorkoutService.ts';
const JOB_DATE = new Date(2026, 10, 28);

const CODE = [
   "import { IWorkout } from './Types';",
   '',
   'export class WorkoutService {}',
   ''
].join('\n');

const OUTPUT = {
   description: 'Loads and saves workouts.',
   remarks: 'WorkoutService wraps the repository.',
   requires: [{ module: './Types', why: 'workout shapes' }],
   provides: [{ symbol: 'WorkoutService', what: 'workout access' }]
};

const LEGACY = [
   `${SENTINEL_OPEN_PREFIX}20250110${SENTINEL_OPEN_SUFFIX}`,
   '// Old generated summary.',
   SENTINEL_CLOSE,
   ''
].join('\n');

const strategy = new JsDocHeaderStrategy();

function apply(source: string, output: unknown = OUTPUT) {
   return strategy.applyHeader(source, output, JOB_DATE, FILE_PATH);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('JsDocHeaderStrategy', () => {
   it('identifies itself as the JSDoc style with a structured-output schema', () => {
      expect(strategy.style).toBe(EHeaderStyle.kJsDoc);
      expect(strategy.promptId).toBe(moduleHeaderJsDocPromptId);
      expect(strategy.outputSchema).toBe(JSDOC_OUTPUT_SCHEMA);
   });

   it('asks for short remarks (60 words at most)', () => {
      expect(strategy.targetWordCount).toBe(60);
   });

   describe('staleReason', () => {
      const options = makeTestDocGenOptions({ timeWindow: ETimeWindow.kOneWeek });

      it('is kMissing without a module block or stamp', () => {
         expect(strategy.staleReason(CODE, options)).toBe(EHeaderStaleReason.kMissing);
         expect(strategy.staleReason(`/**\n * @module X\n */\n${CODE}`, options)).toBe(EHeaderStaleReason.kMissing);
      });

      it('is fresh after applying a header, regardless of the time window', () => {
         const updated = apply(CODE).source!;
         // jobStartedAt in options is 2025-01-15, long before the 2026 stamp; age does not matter.
         expect(strategy.staleReason(updated, makeTestDocGenOptions({ timeWindow: ETimeWindow.kOneWeek }))).toBeNull();
      });

      it('is kChanged when code changes after the header was written', () => {
         const updated = apply(CODE).source!;
         const edited = updated.replace('export class WorkoutService {}', 'export class WorkoutService { x = 1; }');
         expect(strategy.staleReason(edited, options)).toBe(EHeaderStaleReason.kChanged);
      });

      it('stays fresh when only the human description or blank lines change', () => {
         const updated = apply(CODE).source!;
         const edited = updated.replace('Loads and saves workouts.', 'Hand-edited text.').replace('\n\nexport', '\n\n\nexport');
         expect(strategy.staleReason(edited, options)).toBeNull();
      });

      it('is kMissing when a legacy sentinel block is still present', () => {
         const updated = apply(CODE).source!;
         expect(strategy.staleReason(LEGACY + updated, options)).toBe(EHeaderStaleReason.kMissing);
      });
   });

   describe('extractHeader and extractHeaderDate', () => {
      it('returns the JSDoc block and stamp date after applying', () => {
         const updated = apply(CODE).source!;
         const header = strategy.extractHeader(updated);
         expect(header.startsWith('/**')).toBe(true);
         expect(header.endsWith('*/')).toBe(true);
         expect(header).toContain('@provides WorkoutService');
         expect(strategy.extractHeaderDate(updated)).toEqual(JOB_DATE);
      });

      it('falls back to a legacy sentinel block, then to the full source', () => {
         expect(strategy.extractHeader(LEGACY + CODE)).toContain('Old generated summary.');
         expect(strategy.extractHeader(CODE)).toBe(CODE);
         expect(strategy.extractHeaderDate(CODE)).toBeNull();
      });
   });

   describe('buildPromptParameters', () => {
      it('asks for a new description when there is none', () => {
         const params = strategy.buildPromptParameters(CODE, 120);
         expect(params.moduleSource).toBe(CODE);
         expect(params.legacySummary).toBe('(none)');
         expect(params.descriptionInstruction).toContain('Write one');
         expect(params.wordCount).toBe('120');
      });

      it('tells the LLM to return null for a human-written description', () => {
         const params = strategy.buildPromptParameters(`/**\n * @module X\n * Mine.\n */\n${CODE}`, 120);
         expect(params.descriptionInstruction).toContain('Return null');
      });

      it('allows improving a tool-owned description', () => {
         const params = strategy.buildPromptParameters(apply(CODE).source!, 120);
         expect(params.descriptionInstruction).toContain('improved description');
      });

      it('passes legacy sentinel text as background and strips it from the module source', () => {
         const params = strategy.buildPromptParameters(LEGACY + CODE, 120);
         expect(params.legacySummary).toContain('Old generated summary.');
         expect(params.moduleSource).not.toContain('StrongAI');
      });
   });

   describe('applyHeader', () => {
      it('creates a module block named after the file', () => {
         const result = apply(CODE);
         expect(result.warnings).toEqual([]);
         const doc = findModuleJsDoc(result.source!)!;
         expect(doc.moduleName).toBe('WorkoutService');
         expect(doc.description).toBe('Loads and saves workouts.');
         expect(doc.descriptionOwner).toBe(EDescriptionOwner.kTool);
      });

      it('names a .tsx file without its extension', () => {
         const result = strategy.applyHeader(CODE, OUTPUT, JOB_DATE, '/root/Card.tsx');
         expect(findModuleJsDoc(result.source!)!.moduleName).toBe('Card');
      });

      it('replaces a legacy sentinel block and reports it', () => {
         const result = apply(`// Copyright (c) 2025\n\n${LEGACY}${CODE}`);
         expect(result.source).not.toContain('StrongAI');
         expect(result.source).toContain('// Copyright (c) 2025');
         expect(result.notes).toEqual(['replaced legacy sentinel header with JSDoc']);
      });

      it('reports folded hand-written remarks', () => {
         const result = apply(`/**\n * @module WorkoutService\n * @remarks Keep me.\n */\n${CODE}`);
         expect(result.notes).toContain('moved hand-written @remarks into the module description');
         expect(result.source).toContain(' * Keep me.');
      });

      it('omits @remarks when the LLM has nothing non-obvious to add', () => {
         const result = apply(CODE, { ...OUTPUT, remarks: '' });
         expect(result.source).not.toContain('@remarks');
         expect(result.source).toContain('@provides WorkoutService');
      });

      it('drops entries with blank fields', () => {
         const result = apply(CODE, { ...OUTPUT, requires: [{ module: ' ', why: 'x' }, ...OUTPUT.requires] });
         expect(result.source!.match(/@requires/g)).toHaveLength(1);
      });

      it('ignores a generated description when the existing one is human-written', () => {
         const result = apply(`/**\n * @module WorkoutService\n * Mine.\n */\n${CODE}`);
         expect(result.source).toContain(' * Mine.');
         expect(result.source).not.toContain('Loads and saves workouts.');
      });

      it('produces a stable file: applying the same output twice changes nothing', () => {
         const once = apply(CODE).source!;
         expect(apply(once).source).toBe(once);
      });

      it.each([
         ['null (no JSON)', null],
         ['a string', 'plain text'],
         ['a missing field', { description: null, remarks: 'r', requires: [] }],
         ['a wrong type', { ...OUTPUT, requires: 'none' }],
         ['an extra field', { ...OUTPUT, extra: 1 }],
         ['too many entries', { ...OUTPUT, requires: Array.from({ length: MAX_REQUIRES_ENTRIES + 1 }, (_, i) => ({ module: `m${i}`, why: 'w' })) }],
         ['an empty module name', { ...OUTPUT, requires: [{ module: '', why: 'w' }] }]
      ])('leaves the file unchanged with a warning for %s', (_label: string, output: unknown) => {
         const result = apply(CODE, output);
         expect(result.source).toBeNull();
         expect(result.warnings).toHaveLength(1);
      });

      it('leaves the file unchanged when a legacy sentinel is unclosed', () => {
         const result = apply(`${SENTINEL_OPEN_PREFIX}20250110${SENTINEL_OPEN_SUFFIX}\n// orphan\n${CODE}`);
         expect(result.source).toBeNull();
         expect(result.warnings[0]).toContain('unclosed');
      });

      it('writes exactly one @autodoc stamp', () => {
         const once = apply(CODE).source!;
         expect(once.match(new RegExp(`@${AUTODOC_TAG}`, 'g'))).toHaveLength(1);
      });
   });
});
