/**
 * @module JsDocHeaderExtract.test
 * Unit tests for JSDoc module header parsing, hashing and assembly. Pure text; no I/O or LLM.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';

import {
   AUTODOC_TAG,
   EDescriptionOwner,
   IGeneratedModuleDoc,
   JSDOC_WRAP_COLUMN,
   buildModuleJsDoc,
   computeDescriptionHash,
   computeSourceHash,
   detectEol,
   findModuleJsDoc,
   formatAutodocStamp,
   parseAutodocStamp,
   replaceModuleJsDoc
} from '../src/JsDocHeaderExtract';
import { SENTINEL_CLOSE } from '../src/ModuleHeaderExtract';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STAMP_DATE = new Date(2026, 10, 28);

const GENERATED: IGeneratedModuleDoc = {
   description: 'Builds the production visitor set.',
   remarks: 'createAll() wires the visitors with a shared chat driver.',
   requires: [{ module: './DocGenTypes', why: 'visitor and I/O contracts' }],
   provides: [{ symbol: 'VisitorFactory', what: 'production visitor wiring' }]
};

const CODE = [
   "import { a } from './a';",
   '',
   'export const x = a;',
   ''
].join('\n');

function lines(...parts: string[]): string {
   return parts.join('\n');
}

/** Runs the full refresh: find, build, replace. */
function refresh(source: string, generated: IGeneratedModuleDoc = GENERATED, moduleName = 'Example'): string {
   const existing = findModuleJsDoc(source);
   const built = buildModuleJsDoc(existing, moduleName, generated, STAMP_DATE, computeSourceHash(source), detectEol(source));
   return replaceModuleJsDoc(source, built.text);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('JsDocHeaderExtract', () => {
   describe('findModuleJsDoc', () => {
      it('returns null when the file has no @module block', () => {
         expect(findModuleJsDoc(lines('/** Not a module header. */', CODE))).toBeNull();
         expect(findModuleJsDoc(CODE)).toBeNull();
      });

      it('finds the module block with its name, description and offsets', () => {
         const block = lines('/**', ' * @module Example', ' * Hand-written description.', ' */');
         const source = lines('#!/usr/bin/env node', block, '// Copyright (c) 2025', CODE);
         const doc = findModuleJsDoc(source)!;

         expect(doc.moduleName).toBe('Example');
         expect(doc.description).toBe('Hand-written description.');
         expect(doc.descriptionOwner).toBe(EDescriptionOwner.kHuman);
         expect(source.substring(doc.startIndex, doc.endIndex)).toBe(block);
      });

      it('reads a description written before the @module tag', () => {
         const doc = findModuleJsDoc(lines('/**', ' * Leading description.', ' * @module Late', ' */', CODE))!;
         expect(doc.moduleName).toBe('Late');
         expect(doc.description).toBe('Leading description.');
      });

      it('ignores a module block that starts after the preamble', () => {
         const filler = Array.from({ length: 30 }, (_, i) => `const v${i} = ${i};`).join('\n');
         expect(findModuleJsDoc(lines(filler, '/**', ' * @module TooLate', ' */'))).toBeNull();
      });

      it('ignores /** inside a string literal', () => {
         const source = lines('const s = "/** @module Fake */";', '/**', ' * @module Real', ' */', CODE);
         expect(findModuleJsDoc(source)!.moduleName).toBe('Real');
      });

      it('lists human tags in order, excluding tool-owned tags', () => {
         const doc = findModuleJsDoc(lines(
            '/**',
            ' * @module Example',
            ' * @see DESIGN.md',
            ' * @requires ./x - old',
            ' * @deprecated Use Other.',
            ` * @${AUTODOC_TAG} 2026-01-02 src=1a2b3c4d`,
            ' */'
         ))!;
         expect(doc.humanTags).toEqual([
            { tag: 'see', text: 'DESIGN.md' },
            { tag: 'deprecated', text: 'Use Other.' }
         ]);
      });

      it('treats @-lines inside an @example code fence as text, not tags', () => {
         const doc = findModuleJsDoc(lines(
            '/**',
            ' * @module Example',
            ' * @example',
            ' * ```ts',
            ' * @decorator()',
            ' * class X {}',
            ' * ```',
            ' */'
         ))!;
         expect(doc.humanTags.map(t => t.tag)).toEqual(['example']);
         expect(doc.humanTags[0].text).toContain('@decorator()');
      });

      it('marks the description tool-owned only when it matches the stamp hash', () => {
         const description = 'Generated text.';
         const stamp = (desc: string) => ` * @${AUTODOC_TAG} 2026-01-02 src=1a2b3c4d desc=${desc}`;
         const make = (text: string, descHash: string) =>
            lines('/**', ' * @module Example', ` * ${text}`, ' *', stamp(descHash), ' */');

         const matching = computeDescriptionHash(description);
         expect(findModuleJsDoc(make(description, matching))!.descriptionOwner).toBe(EDescriptionOwner.kTool);
         expect(findModuleJsDoc(make('Edited by a human.', matching))!.descriptionOwner).toBe(EDescriptionOwner.kHuman);
      });

      it('reports no description owner when the block has none', () => {
         expect(findModuleJsDoc(lines('/** @module Tiny */', CODE))!.descriptionOwner).toBe(EDescriptionOwner.kNone);
      });

      it('flags hand-written @remarks only before the tool has adopted the file', () => {
         const withRemarks = lines('/**', ' * @module Example', ' * @remarks Hand-written.', ' */');
         expect(findModuleJsDoc(withRemarks)!.hasHumanRemarks).toBe(true);

         const adopted = lines('/**', ' * @module Example', ' * @remarks Generated.', ` * @${AUTODOC_TAG} 2026-01-02 src=1a2b3c4d`, ' */');
         expect(findModuleJsDoc(adopted)!.hasHumanRemarks).toBe(false);
      });
   });

   describe('stamp', () => {
      it('formats and parses a stamp', () => {
         const stamp = { date: STAMP_DATE, sourceHash: '1a2b3c4d', descriptionHash: '9f8e7d6c' };
         const text = formatAutodocStamp(stamp);
         expect(text).toBe('2026-11-28 src=1a2b3c4d desc=9f8e7d6c');
         expect(parseAutodocStamp(text)).toEqual(stamp);
      });

      it('parses a stamp without a description hash', () => {
         expect(parseAutodocStamp('2026-11-28 src=1a2b3c4d')!.descriptionHash).toBeNull();
      });

      it.each([
         ['2026-13-01 src=1a2b3c4d'],
         ['2026-02-30 src=1a2b3c4d'],
         ['2026-11-28 src=XYZ'],
         ['2026-11-28'],
         ['']
      ])('rejects malformed stamp %p', (text: string) => {
         expect(parseAutodocStamp(text)).toBeNull();
      });

      it('keeps the stamp line under 80 characters', () => {
         const built = buildModuleJsDoc(null, 'Example', GENERATED, STAMP_DATE, '1a2b3c4d', '\n').text;
         const stampLine = built.split('\n').find(line => line.includes(`@${AUTODOC_TAG}`))!;
         expect(stampLine.length).toBeLessThan(80);
      });
   });

   describe('computeSourceHash', () => {
      const withBlock = lines('/**', ' * @module Example', ' * Text.', ' */', CODE);

      it('ignores the module block, blank lines, trailing spaces and line endings', () => {
         const hash = computeSourceHash(CODE);
         expect(computeSourceHash(withBlock)).toBe(hash);
         expect(computeSourceHash(CODE.replace(/\n/g, '\r\n'))).toBe(hash);
         expect(computeSourceHash(CODE.replace('export', '\n\nexport').replace(';', ';   '))).toBe(hash);
      });

      it('ignores legacy sentinel blocks', () => {
         const legacy = lines('// ===Start StrongAI Generated Comment (20250110)===', '// Old.', SENTINEL_CLOSE, '', CODE);
         expect(computeSourceHash(legacy)).toBe(computeSourceHash(CODE));
      });

      it('changes when code changes', () => {
         expect(computeSourceHash(CODE.replace('x = a', 'x = a + 1'))).not.toBe(computeSourceHash(CODE));
      });

      it('is unchanged by writing the header', () => {
         expect(computeSourceHash(refresh(CODE))).toBe(computeSourceHash(CODE));
         expect(computeSourceHash(refresh(withBlock))).toBe(computeSourceHash(withBlock));
      });
   });

   describe('buildModuleJsDoc and replaceModuleJsDoc', () => {
      it('creates a complete block at the top of a file with no module block', () => {
         const updated = refresh(CODE);
         expect(updated).toBe(lines(
            '/**',
            ' * @module Example',
            ' * Builds the production visitor set.',
            ' *',
            ' * @remarks createAll() wires the visitors with a shared chat driver.',
            ' * @requires ./DocGenTypes - visitor and I/O contracts',
            ' * @provides VisitorFactory - production visitor wiring',
            ` * @${AUTODOC_TAG} 2026-11-28 src=${computeSourceHash(CODE)} desc=${computeDescriptionHash(GENERATED.description!)}`,
            ' */',
            CODE
         ));
      });

      it('inserts a new block after a shebang', () => {
         const updated = refresh(lines('#!/usr/bin/env node', CODE));
         expect(updated.startsWith('#!/usr/bin/env node\n/**\n * @module Example\n')).toBe(true);
      });

      it('keeps a human description byte for byte and does not add a generated one', () => {
         const source = lines('/**', ' * @module Example', ' * Hand-written', ' *   description.', ' */', CODE);
         const updated = refresh(source);
         expect(updated).toContain(' * @module Example\n * Hand-written\n *   description.\n *\n * @remarks');
         expect(updated).not.toContain(GENERATED.description!);
         expect(findModuleJsDoc(updated)!.stamp!.descriptionHash).toBeNull();
      });

      it('refreshes a tool-owned description and keeps it tool-owned', () => {
         const first = refresh(CODE);
         const updated = refresh(first, { ...GENERATED, description: 'A better description.' });
         const doc = findModuleJsDoc(updated)!;
         expect(doc.description).toBe('A better description.');
         expect(doc.descriptionOwner).toBe(EDescriptionOwner.kTool);
      });

      it('keeps a tool-owned description when no new one is generated', () => {
         const first = refresh(CODE);
         const updated = refresh(first, { ...GENERATED, description: null });
         expect(findModuleJsDoc(updated)!.description).toBe(GENERATED.description);
         expect(findModuleJsDoc(updated)!.descriptionOwner).toBe(EDescriptionOwner.kTool);
      });

      it('treats a human edit to a generated description as human-owned from then on', () => {
         const first = refresh(CODE);
         const edited = first.replace('Builds the production visitor set.', 'My own words.');
         const updated = refresh(edited, { ...GENERATED, description: 'Should not appear.' });
         expect(updated).toContain(' * My own words.');
         expect(updated).not.toContain('Should not appear.');
      });

      it('passes human tags through verbatim and in order, and replaces tool tags', () => {
         const source = lines(
            '/**',
            ' * @module Example',
            ' * Text.',
            ' *',
            ' * @see DESIGN.md',
            ' * @example',
            ' * ```ts',
            ' * @decorator()',
            ' * const y = 1;',
            ' * ```',
            ' * @requires ./old - stale entry',
            ` * @${AUTODOC_TAG} 2026-01-02 src=00000000`,
            ' */',
            CODE
         );
         const updated = refresh(source);
         expect(updated).toContain([
            ' * @see DESIGN.md',
            ' * @example',
            ' * ```ts',
            ' * @decorator()',
            ' * const y = 1;',
            ' * ```',
            ' *',
            ' * @remarks'
         ].join('\n'));
         expect(updated).not.toContain('./old');
         expect(updated.match(new RegExp(`@${AUTODOC_TAG}`, 'g'))).toHaveLength(1);
      });

      it('is idempotent: refreshing twice with the same content gives the same file', () => {
         const source = lines('/**', ' * @module Example', ' * Text.', ' * @see X', ' */', CODE);
         const once = refresh(source);
         expect(refresh(once)).toBe(once);
         const fresh = refresh(CODE);
         expect(refresh(fresh)).toBe(fresh);
      });

      it('folds hand-written @remarks into the description on first adoption', () => {
         const source = lines('/**', ' * @module Example', ' * Text.', ' * @remarks Keep this note.', ' */', CODE);
         const existing = findModuleJsDoc(source)!;
         const built = buildModuleJsDoc(existing, 'Example', GENERATED, STAMP_DATE, computeSourceHash(source), '\n');

         expect(built.foldedRemarks).toBe(true);
         const doc = findModuleJsDoc(replaceModuleJsDoc(source, built.text))!;
         // Folded remarks become a separate paragraph of the description.
         expect(doc.description).toBe('Text.\n\nKeep this note.');
         expect(doc.descriptionOwner).toBe(EDescriptionOwner.kHuman);
         expect(built.text).toContain(` * @remarks ${GENERATED.remarks}`);
      });

      it('expands a one-line /** @module X */ block', () => {
         const updated = refresh(lines('/** @module Tiny */', CODE), GENERATED, 'Tiny');
         expect(updated.startsWith('/**\n * @module Tiny\n * Builds the production visitor set.\n')).toBe(true);
      });

      it('leaves text after the closing */ on the same line in place', () => {
         const source = lines('/**', ' * @module Example', ' */ // trailing note', CODE);
         expect(refresh(source)).toContain(' */ // trailing note\n');
      });

      it('escapes */ in generated text', () => {
         const updated = refresh(CODE, { ...GENERATED, remarks: 'Matches /* and */ markers.' });
         expect(updated).toContain('Matches /* and *\\/ markers.');
         expect(findModuleJsDoc(updated)).not.toBeNull();
      });

      it('never starts a wrapped line with @, so package names are not read as tags', () => {
         const long = `${'word '.repeat(18)}@jonverrier/prompt-repository provides drivers.`;
         const updated = refresh(CODE, { ...GENERATED, remarks: long, requires: [], provides: [] });
         const doc = findModuleJsDoc(updated)!;
         expect(doc.block.tags.map(t => t.tag)).toEqual(['module', 'remarks', AUTODOC_TAG]);
      });

      it('wraps generated lines to the column limit', () => {
         const updated = refresh(CODE, { ...GENERATED, remarks: 'lorem ipsum '.repeat(40) });
         for (const line of updated.split('\n').filter(l => l.startsWith(' * '))) {
            expect(line.length).toBeLessThanOrEqual(JSDOC_WRAP_COLUMN);
         }
      });

      it('keeps CRLF line endings', () => {
         const source = lines('/**', ' * @module Example', ' * Text.', ' */', CODE).replace(/\n/g, '\r\n');
         const updated = refresh(source);
         expect(updated).not.toMatch(/[^\r]\n/);
         expect(refresh(updated)).toBe(updated);
      });
   });
});
