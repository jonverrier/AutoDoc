/**
 * @module ModuleHeaderVisitor.test
 * Unit tests for ModuleHeaderVisitor. All LLM calls and file I/O are mocked
 * via injected interfaces. No real filesystem or network calls are made.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';
import sinon from 'sinon';

import { ModuleHeaderVisitor } from '../src/ModuleHeaderVisitor';
import {
   IFileReader,
   IFileWriter,
   IDocGenOptions,
   ETimeWindow,
   EC4DiagramType
} from '../src/DocGenTypes';
import { IChatDriver, IPromptRepository, IPrompt } from '@jonverrier/prompt-repository';
import { moduleHeaderCommentPromptId } from '../src/PromptIds';
import { makeTestDocGenOptions } from './testDocGenOptions';
import { JsDocHeaderStrategy } from '../src/JsDocHeaderStrategy';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_COMMENT = 'This module exports a WorkoutService that handles scheduling.';

const SAMPLE_SOURCE = `// Copyright (c) 2025, 2026 Jon Verrier
import { something } from 'somewhere';
export class MyClass {}
`;

function makeSentinelSource(dateStr: string, comment = FAKE_COMMENT): string {
   return [
      `// ===Start StrongAI Generated Comment (${dateStr})===`,
      `// ${comment}`,
      '// ===End StrongAI Generated Comment===',
      SAMPLE_SOURCE
   ].join('\n');
}

function makeOptions(overrides?: Partial<IDocGenOptions>): IDocGenOptions {
   return makeTestDocGenOptions({
      timeWindow: ETimeWindow.kOneWeek,
      ...overrides
   });
}

function makePromptRepo(): IPromptRepository {
   const fakePrompt: IPrompt = {
      id: moduleHeaderCommentPromptId,
      name: 'ModuleHeaderComment',
      version: '1.0',
      systemPrompt: 'You are a senior engineer.',
      userPrompt: 'Source: {moduleSource} WordCount: {wordCount}',
      userPromptParameters: [
         { name: 'moduleSource', description: '', type: 'kString', required: true },
         { name: 'wordCount',    description: '', type: 'kNumber', required: true }
      ]
   };
   return {
      getPrompt:         sinon.stub().returns(fakePrompt),
      expandSystemPrompt: sinon.stub().returns('You are a senior engineer.'),
      expandUserPrompt:  sinon.stub().returns('Summarise this module.')
   } as unknown as IPromptRepository;
}

function makeChatDriver(returnValue = FAKE_COMMENT): IChatDriver {
   return {
      getModelResponse:                      sinon.stub().resolves(returnValue),
      getStreamedModelResponse:              sinon.stub(),
      getModelResponseWithForcedTools:       sinon.stub(),
      getStreamedModelResponseWithForcedTools: sinon.stub(),
      getConstrainedModelResponse:           sinon.stub()
   } as unknown as IChatDriver;
}

function makeFileReader(source: string): IFileReader {
   return { readFile: sinon.stub().resolves(source) };
}

function makeFileWriter(): sinon.SinonStubbedInstance<IFileWriter> & IFileWriter {
   return { writeFile: sinon.stub().resolves() } as unknown as sinon.SinonStubbedInstance<IFileWriter> & IFileWriter;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ModuleHeaderVisitor', () => {
   afterEach(() => sinon.restore());

   // -------------------------------------------------------------------------
   describe('insertion placement (@module + copyright + JSDoc)', () => {
      it('inserts after copyright, before JSDoc that documents first export', async () => {
         const source = `/**
 * @module Chat.AzureOpenAI
 * Concrete implementation for Azure OpenAI.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { AzureOpenAI } from 'openai';

/**
 * Concrete implementation of GenericOpenAIChatDriver for Azure OpenAI model.
 * @extends {GenericOpenAIChatDriver}
 */
export class AzureOpenAIChatDriver {}
`;
         const writer = makeFileWriter();
         const visitor = new ModuleHeaderVisitor(makeFileReader(source), writer, makeChatDriver(), makePromptRepo());
         await visitor.visit('/root', ['/root/Chat.AzureOpenAI.ts'], makeOptions());

         const written = (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
         const copyrightIdx = written.indexOf('// Copyright (c) 2025, 2026 Jon Verrier');
         const sentinelIdx = written.indexOf('===Start StrongAI Generated Comment');
         const jsdocIdx = written.indexOf('/**\n * Concrete implementation of GenericOpenAIChatDriver');
         const exportIdx = written.indexOf('export class AzureOpenAIChatDriver');

         expect(copyrightIdx).toBeGreaterThanOrEqual(0);
         expect(sentinelIdx).toBeGreaterThanOrEqual(0);
         expect(jsdocIdx).toBeGreaterThanOrEqual(0);
         expect(exportIdx).toBeGreaterThanOrEqual(0);
         // Block must appear after copyright and before the JSDoc that documents the export
         expect(sentinelIdx).toBeGreaterThan(copyrightIdx);
         expect(jsdocIdx).toBeGreaterThan(sentinelIdx);
         expect(exportIdx).toBeGreaterThan(jsdocIdx);
      });
   });

   // -------------------------------------------------------------------------
   describe('regeneration (strip then insert)', () => {
      const MODULE_SOURCE = [
         '/**',
         ' * @module Example',
         ' * Hand-written description.',
         ' */',
         '// Copyright (c) 2025, 2026 Jon Verrier',
         '',
         "import { something } from 'somewhere';",
         'export class MyClass {}',
         ''
      ].join('\n');

      async function regenerate(source: string): Promise<string> {
         const writer = makeFileWriter();
         const visitor = new ModuleHeaderVisitor(makeFileReader(source), writer, makeChatDriver(), makePromptRepo());
         await visitor.visit('/root', ['/root/Example.ts'], makeOptions());
         return (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
      }

      it('keeps the @module JSDoc closed when a stale sentinel was merged onto its close line', async () => {
         const merged = MODULE_SOURCE.replace(
            ' */\n',
            ' */ // ===Start StrongAI Generated Comment (20240101)===\n// Old summary.\n// ===End StrongAI Generated Comment===\n'
         );

         const written = await regenerate(merged);

         expect(written).toContain(' * Hand-written description.\n */\n// Copyright');
         expect(written).not.toContain('Old summary.');
         expect(written).toContain(`// ${FAKE_COMMENT}`);
         // Exactly one JSDoc opener and one closer in the preamble module block.
         expect(written.match(/\/\*\*/g)).toHaveLength(1);
         expect(written.match(/\*\//g)).toHaveLength(1);
      });

      it('does not accumulate blank lines across repeated regenerations', async () => {
         const first = await regenerate(MODULE_SOURCE);
         // Back-date the header so the second run treats it as stale.
         const stale = first.replace(/Comment \(\d{8}\)/, 'Comment (20240101)');
         const second = await regenerate(stale);

         expect(second).toBe(first);
      });
   });

   // -------------------------------------------------------------------------
   describe('visit', () => {
      it('calls the LLM and writes the file when no header is present', async () => {
         const writer  = makeFileWriter();
         const driver  = makeChatDriver();
         const visitor = new ModuleHeaderVisitor(makeFileReader(SAMPLE_SOURCE), writer, driver, makePromptRepo());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(1);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(1);
         const written = (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
         expect(written).toContain('===Start StrongAI Generated Comment');
      });

      it('skips the file when the header is fresh', async () => {
         const writer  = makeFileWriter();
         const driver  = makeChatDriver();
         // Header dated 3 days ago, time window = 1 week → fresh
         const freshSource = makeSentinelSource('20250112'); // 3 days before 2025-01-15
         const visitor = new ModuleHeaderVisitor(makeFileReader(freshSource), writer, driver, makePromptRepo());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });

      it('does not call LLM or write when dryRun is enabled', async () => {
         const writer  = makeFileWriter();
         const driver  = makeChatDriver();
         const staleSource = makeSentinelSource('20250101');
         const visitor = new ModuleHeaderVisitor(makeFileReader(staleSource), writer, driver, makePromptRepo());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions({ dryRun: true }));

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });

      it('regenerates a stale header', async () => {
         const writer  = makeFileWriter();
         const driver  = makeChatDriver('New generated comment');
         // Header dated 14 days ago, time window = 1 week → stale
         const staleSource = makeSentinelSource('20250101');
         const visitor = new ModuleHeaderVisitor(makeFileReader(staleSource), writer, driver, makePromptRepo());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(1);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(1);
         const written = (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
         expect(written).toContain('New generated comment');
         // Old content should not remain
         expect(written).not.toContain(FAKE_COMMENT);
      });

      it('processes multiple files in a directory', async () => {
         const writer  = makeFileWriter();
         const driver  = makeChatDriver();
         const visitor = new ModuleHeaderVisitor(makeFileReader(SAMPLE_SOURCE), writer, driver, makePromptRepo());

         await visitor.visit('/root', ['/root/A.ts', '/root/B.ts', '/root/C.ts'], makeOptions());

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(3);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(3);
      });

      it('throws InvalidOperationError when prompt is not found', async () => {
         const noPromptRepo: IPromptRepository = {
            getPrompt:          sinon.stub().returns(undefined),
            expandSystemPrompt: sinon.stub().returns(''),
            expandUserPrompt:   sinon.stub().returns('')
         } as unknown as IPromptRepository;

         const visitor = new ModuleHeaderVisitor(
            makeFileReader(SAMPLE_SOURCE), makeFileWriter(), makeChatDriver(), noPromptRepo
         );

         await expect(
            visitor.visit('/root', ['/root/A.ts'], makeOptions())
         ).rejects.toThrow();
      });
   });

   // -------------------------------------------------------------------------
   describe('structured output (JSDoc strategy)', () => {
      const JSDOC_OUTPUT = {
         description: 'Schedules workouts.',
         remarks: 'MyClass is the entry point.',
         requires: [{ module: 'somewhere', why: 'helpers' }],
         provides: [{ symbol: 'MyClass', what: 'scheduling' }]
      };

      function makeStructuredDriver(output: unknown): IChatDriver {
         return {
            getModelResponse:            sinon.stub().resolves('unused'),
            getConstrainedModelResponse: sinon.stub().resolves(output)
         } as unknown as IChatDriver;
      }

      it('requests schema-constrained output and writes a JSDoc block', async () => {
         const writer  = makeFileWriter();
         const driver  = makeStructuredDriver(JSDOC_OUTPUT);
         const strategy = new JsDocHeaderStrategy();
         const visitor = new ModuleHeaderVisitor(makeFileReader(SAMPLE_SOURCE), writer, driver, makePromptRepo(), strategy);

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         const constrained = driver.getConstrainedModelResponse as sinon.SinonStub;
         expect(constrained.callCount).toBe(1);
         expect(constrained.firstCall.args[3]).toBe(strategy.outputSchema);
         expect(constrained.firstCall.args[4]).toBeNull();
         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);

         const written = (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
         expect(written.startsWith('/**\n * @module MyModule\n * Schedules workouts.')).toBe(true);
         expect(written).not.toContain('StrongAI');
      });

      it('leaves the file unchanged and warns when the LLM returns no usable JSON', async () => {
         const warn    = sinon.stub(console, 'warn');
         const writer  = makeFileWriter();
         const visitor = new ModuleHeaderVisitor(
            makeFileReader(SAMPLE_SOURCE), writer, makeStructuredDriver(null), makePromptRepo(), new JsDocHeaderStrategy());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
         expect(warn.calledOnce).toBe(true);
         expect(String(warn.firstCall.args[0])).toContain('/root/MyModule.ts');
      });

      it('skips a file whose JSDoc header matches the current source', async () => {
         const strategy = new JsDocHeaderStrategy();
         const fresh = strategy.applyHeader(SAMPLE_SOURCE, JSDOC_OUTPUT, new Date(2024, 0, 1), '/root/MyModule.ts').source!;
         const driver = makeStructuredDriver(JSDOC_OUTPUT);
         const writer = makeFileWriter();
         const visitor = new ModuleHeaderVisitor(makeFileReader(fresh), writer, driver, makePromptRepo(), strategy);

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         expect((driver.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });

      it("passes the strategy's own word target to the prompt", async () => {
         const promptRepo = makePromptRepo();
         const strategy = new JsDocHeaderStrategy();
         const visitor = new ModuleHeaderVisitor(
            makeFileReader(SAMPLE_SOURCE), makeFileWriter(), makeStructuredDriver(JSDOC_OUTPUT), promptRepo, strategy);

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions());

         const params = (promptRepo.expandUserPrompt as sinon.SinonStub).firstCall.args[1] as Record<string, string>;
         expect(params.wordCount).toBe(String(strategy.targetWordCount));
      });

      it('logs the stale reason in dry-run mode', async () => {
         const log     = sinon.stub(console, 'log');
         const visitor = new ModuleHeaderVisitor(
            makeFileReader(SAMPLE_SOURCE), makeFileWriter(), makeStructuredDriver(JSDOC_OUTPUT), makePromptRepo(), new JsDocHeaderStrategy());

         await visitor.visit('/root', ['/root/MyModule.ts'], makeOptions({ dryRun: true }));

         expect(log.calledWithMatch('would update module header (missing): /root/MyModule.ts')).toBe(true);
      });
   });
});
