/**
 * @module StripHeaderVisitor.test
 * Unit tests for StripHeaderVisitor and removeModuleHeaderBlocks. File I/O and the LLM are mocked.
 * Round-trip tests insert a header with ModuleHeaderVisitor, then strip it, and expect the original text.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';
import sinon from 'sinon';

import { IChatDriver, IPromptRepository } from '@jonverrier/prompt-repository';
import { StripHeaderVisitor } from '../src/StripHeaderVisitor';
import { ModuleHeaderVisitor } from '../src/ModuleHeaderVisitor';
import { EVisitorPriority, IFileReader, IFileWriter } from '../src/DocGenTypes';
import {
   SENTINEL_CLOSE,
   SENTINEL_OPEN_PREFIX,
   SENTINEL_OPEN_SUFFIX,
   removeModuleHeaderBlocks
} from '../src/ModuleHeaderExtract';
import { makeTestDocGenOptions } from './testDocGenOptions';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FILE_PATH = '/root/Example.ts';

function sentinelLines(comment = 'Generated summary.'): string[] {
   return [
      `${SENTINEL_OPEN_PREFIX}20250110${SENTINEL_OPEN_SUFFIX}`,
      `// ${comment}`,
      SENTINEL_CLOSE
   ];
}

function makeFileReader(source: string): IFileReader {
   return { readFile: sinon.stub().resolves(source) };
}

function makeFileWriter(): IFileWriter & { writeFile: sinon.SinonStub } {
   return { writeFile: sinon.stub().resolves() };
}

function makeChatDriver(): IChatDriver {
   return {
      getModelResponse: sinon.stub().resolves('Line one of the summary.\nLine two of the summary.')
   } as unknown as IChatDriver;
}

function makePromptRepo(): IPromptRepository {
   return {
      getPrompt:          sinon.stub().returns({ id: 'x' }),
      expandSystemPrompt: sinon.stub().returns('system'),
      expandUserPrompt:   sinon.stub().returns('user')
   } as unknown as IPromptRepository;
}

/** Inserts a header with the real ModuleHeaderVisitor and returns the written source. */
async function insertHeader(original: string): Promise<string> {
   const writer = makeFileWriter();
   const visitor = new ModuleHeaderVisitor(makeFileReader(original), writer, makeChatDriver(), makePromptRepo());
   await visitor.visit('/root', [FILE_PATH], makeTestDocGenOptions());
   expect(writer.writeFile.calledOnce).toBe(true);
   return writer.writeFile.firstCall.args[1] as string;
}

const ROUND_TRIP_FIXTURES: Record<string, string> = {
   'no preamble': [
      "import { a } from './a';",
      'export const x = a;',
      ''
   ].join('\n'),
   'copyright line, no blank line after': [
      '// Copyright (c) 2025 Example',
      "import { a } from './a';",
      ''
   ].join('\n'),
   'copyright line, blank line after': [
      '// Copyright (c) 2025 Example',
      '',
      "import { a } from './a';",
      ''
   ].join('\n'),
   '@module JSDoc then copyright': [
      '/**',
      ' * @module Example',
      ' * Hand-written description.',
      ' */',
      '// Copyright (c) 2025 Example',
      '',
      "import { a } from './a';",
      ''
   ].join('\n'),
   'shebang, JSDoc and copyright': [
      '#!/usr/bin/env node',
      '/**',
      ' * @module cli',
      ' */',
      '// Copyright (c) 2025 Example',
      '',
      'main();',
      ''
   ].join('\n')
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('removeModuleHeaderBlocks', () => {
   for (const [name, original] of Object.entries(ROUND_TRIP_FIXTURES)) {
      it(`restores the original file after insertion (${name})`, async () => {
         const withHeader = await insertHeader(original);
         expect(withHeader).toContain(SENTINEL_CLOSE);

         const result = removeModuleHeaderBlocks(withHeader);
         expect(result.unclosed).toBe(false);
         expect(result.removedCount).toBe(1);
         expect(result.source).toBe(original);
      });
   }

   it('restores a CRLF file and keeps CRLF line endings', async () => {
      const original = ROUND_TRIP_FIXTURES['copyright line, blank line after'].replace(/\n/g, '\r\n');
      const withHeader = (await insertHeader(original));
      // ModuleHeaderVisitor writes LF inside the block; simulate a CRLF checkout of that file.
      const crlf = withHeader.replace(/\r?\n/g, '\r\n');

      const result = removeModuleHeaderBlocks(crlf);
      expect(result.source).toBe(original);
      expect(result.source).not.toMatch(/[^\r]\n/);
   });

   it('keeps a JSDoc close marker that shares a line with the opening sentinel', () => {
      const source = [
         '/**',
         ' * @module Example',
         ` */ ${sentinelLines()[0]}`,
         sentinelLines()[1],
         SENTINEL_CLOSE,
         '',
         'export class MyClass {}',
         ''
      ].join('\n');

      const result = removeModuleHeaderBlocks(source);
      expect(result.removedCount).toBe(1);
      expect(result.source).toBe([
         '/**',
         ' * @module Example',
         ' */',
         'export class MyClass {}',
         ''
      ].join('\n'));
   });

   it('removes multiple blocks', () => {
      const source = [...sentinelLines('First.'), '', ...sentinelLines('Second.'), '', 'export {};', ''].join('\n');
      const result = removeModuleHeaderBlocks(source);
      expect(result.removedCount).toBe(2);
      expect(result.source).not.toContain('StrongAI');
      expect(result.source).toContain('export {};');
   });

   it('returns the source unchanged when there is no block', () => {
      const source = ROUND_TRIP_FIXTURES['no preamble'];
      expect(removeModuleHeaderBlocks(source)).toEqual({ source, removedCount: 0, unclosed: false });
   });

   it('leaves the source unchanged when an opening sentinel is unclosed', () => {
      const source = [...sentinelLines('Closed.'), '', sentinelLines()[0], '// orphan', 'export {};', ''].join('\n');
      expect(removeModuleHeaderBlocks(source)).toEqual({ source, removedCount: 0, unclosed: true });
   });

   it('removes only sentinel text, never a hand-written comment between blocks and code', () => {
      const source = [...sentinelLines(), '', '// Hand-written note.', 'export {};', ''].join('\n');
      const result = removeModuleHeaderBlocks(source);
      expect(result.source).toBe(['// Hand-written note.', 'export {};', ''].join('\n'));
   });
});

describe('StripHeaderVisitor', () => {
   afterEach(() => sinon.restore());

   it('runs at kFirst on .ts and .tsx files', () => {
      const visitor = new StripHeaderVisitor(makeFileReader(''), makeFileWriter());
      expect(visitor.priority).toBe(EVisitorPriority.kFirst);
      expect(visitor.fileSpecs).toEqual(['*.ts', '*.tsx']);
   });

   it('writes the stripped source when a block is present', async () => {
      const source = [...sentinelLines(), '', 'export {};', ''].join('\n');
      const writer = makeFileWriter();
      const visitor = new StripHeaderVisitor(makeFileReader(source), writer);

      await visitor.visit('/root', [FILE_PATH], makeTestDocGenOptions({ stripHeaders: true }));

      expect(writer.writeFile.calledOnceWith(FILE_PATH, 'export {};\n')).toBe(true);
      expect(visitor.strippedCount).toBe(1);
      expect(visitor.scannedCount).toBe(1);
   });

   it('does not count a file as stripped when its write fails', async () => {
      const source = [...sentinelLines(), '', 'export {};', ''].join('\n');
      const writer = makeFileWriter();
      writer.writeFile.rejects(new Error('disk full'));
      const visitor = new StripHeaderVisitor(makeFileReader(source), writer);

      await expect(visitor.visit('/root', [FILE_PATH], makeTestDocGenOptions({ stripHeaders: true })))
         .rejects.toThrow('disk full');

      expect(visitor.strippedCount).toBe(0);
      expect(visitor.scannedCount).toBe(1);
   });

   it('does not write files without a block', async () => {
      const writer = makeFileWriter();
      const visitor = new StripHeaderVisitor(makeFileReader('export {};\n'), writer);

      await visitor.visit('/root', [FILE_PATH], makeTestDocGenOptions({ stripHeaders: true }));

      expect(writer.writeFile.called).toBe(false);
      expect(visitor.strippedCount).toBe(0);
      expect(visitor.scannedCount).toBe(1);
   });

   it('does not write and warns when a sentinel is unclosed', async () => {
      const warn = sinon.stub(console, 'warn');
      const writer = makeFileWriter();
      const visitor = new StripHeaderVisitor(makeFileReader(`${sentinelLines()[0]}\nexport {};\n`), writer);

      await visitor.visit('/root', [FILE_PATH], makeTestDocGenOptions({ stripHeaders: true }));

      expect(writer.writeFile.called).toBe(false);
      expect(warn.calledOnce).toBe(true);
      expect(String(warn.firstCall.args[0])).toContain(FILE_PATH);
   });

   it('logs instead of writing in dry-run mode', async () => {
      const log = sinon.stub(console, 'log');
      const writer = makeFileWriter();
      const source = [...sentinelLines(), '', 'export {};', ''].join('\n');
      const visitor = new StripHeaderVisitor(makeFileReader(source), writer);
      const options = makeTestDocGenOptions({ stripHeaders: true, dryRun: true });

      await visitor.visit('/root', [FILE_PATH], options);
      await visitor.finalize(options);

      expect(writer.writeFile.called).toBe(false);
      expect(log.calledWithMatch(`would strip module header: ${FILE_PATH}`)).toBe(true);
      expect(log.calledWith('Would strip module headers from 1 of 1 files')).toBe(true);
   });

   it('reports a summary in finalize', async () => {
      const log = sinon.stub(console, 'log');
      const withBlock = [...sentinelLines(), '', 'export {};', ''].join('\n');
      const reader: IFileReader = {
         readFile: sinon.stub()
            .onFirstCall().resolves(withBlock)
            .onSecondCall().resolves('export {};\n')
      };
      const visitor = new StripHeaderVisitor(reader, makeFileWriter());
      const options = makeTestDocGenOptions({ stripHeaders: true });

      await visitor.visit('/root', ['/root/A.ts', '/root/B.ts'], options);
      await visitor.finalize(options);

      expect(log.calledWith('Stripped module headers from 1 of 2 files')).toBe(true);
   });
});
