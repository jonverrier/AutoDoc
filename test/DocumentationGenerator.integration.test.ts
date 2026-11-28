/**
 * @module DocumentationGenerator.integration.test
 * Integration tests for the documentation generator pipeline.
 * Uses real PromptInMemoryRepository loaded from Prompts.json but mocks
 * all file I/O and LLM calls — no real filesystem or network access.
 * Uses path.join throughout so tests run correctly on both Unix and Windows.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';
import sinon from 'sinon';
import * as nodePath from 'path';

import { PromptInMemoryRepository } from '@jonverrier/prompt-repository';
import type { IPrompt, IChatDriver } from '@jonverrier/prompt-repository';

import { ModuleHeaderVisitor } from '../src/ModuleHeaderVisitor';
import { C4DiagramVisitor } from '../src/C4DiagramVisitor';
import { RollupC4Visitor } from '../src/RollupC4Visitor';
import { DirectoryTreeTraverser } from '../src/DirectoryTreeTraverser';
import {
   IFileReader,
   IFileWriter,
   IDirectoryReader,
   IFileFilter,
   IDocGenOptions,
   ETimeWindow,
   EC4DiagramType,
   EHeaderStyle
} from '../src/DocGenTypes';
import { makeTestDocGenOptions } from './testDocGenOptions';
import { HeaderStrategyFactory } from '../src/HeaderStrategyFactory';

import typedPrompts from '../src/Prompts.json';

// ---------------------------------------------------------------------------
// Platform-safe fake root directory
// ---------------------------------------------------------------------------

const FAKE_ROOT = nodePath.resolve('fakedir');

// ---------------------------------------------------------------------------
// Representative TypeScript file content strings (no real files read)
// ---------------------------------------------------------------------------

const UI_SOURCE = `// Copyright (c) 2025, 2026 Jon Verrier
import React from 'react';
export interface IUserProfile { userId: string; displayName: string; }
export function UserProfileCard({ profile }: { profile: IUserProfile }) {
   return React.createElement('div', null, profile.displayName);
}`;

const SERVICE_SOURCE = `// Copyright (c) 2025, 2026 Jon Verrier
export interface IWorkout { workoutId: string; title: string; }
export class WorkoutService {
   async getWorkout(id: string): Promise<IWorkout> { throw new Error('nyi'); }
}`;

const REPO_SOURCE = `// Copyright (c) 2025, 2026 Jon Verrier
export interface IExercise { exerciseId: string; name: string; }
export class ExerciseRepository {
   async findById(id: string): Promise<IExercise | null> { return null; }
}`;

// Use path.join so keys match what the traverser will produce on any OS
const SYNTHETIC_FILES: Record<string, string> = {
   [nodePath.join(FAKE_ROOT, 'UserProfileComponent.tsx')]: UI_SOURCE,
   [nodePath.join(FAKE_ROOT, 'WorkoutService.ts')]:        SERVICE_SOURCE,
   [nodePath.join(FAKE_ROOT, 'ExerciseRepository.ts')]:    REPO_SOURCE
};

const SYNTHETIC_FILE_NAMES = ['UserProfileComponent.tsx', 'WorkoutService.ts', 'ExerciseRepository.ts'];

// ---------------------------------------------------------------------------
// Fake LLM responses
// ---------------------------------------------------------------------------

const FAKE_HEADER_COMMENT = 'This module exports a user-facing React component.';
const FAKE_DIAGRAM = `Overview section here.

\`\`\`mermaid
C4Component
   title Fake C4 Diagram
   Container(a, "A", "TypeScript", "does stuff")
\`\`\`

Key components: UserProfileCard, WorkoutService, ExerciseRepository.`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeOptions(overrides?: Partial<IDocGenOptions>): IDocGenOptions {
   return makeTestDocGenOptions({
      rootDir: FAKE_ROOT,
      fileSpecs: ['*.ts', '*.tsx'],
      timeWindow: ETimeWindow.kOneWeek,
      c4DiagramTypes: [EC4DiagramType.kComponent],
      ...overrides
   });
}

function makeChatDriver(headerResponse = FAKE_HEADER_COMMENT, diagramResponse = FAKE_DIAGRAM): IChatDriver {
   let callCount = 0;
   return {
      getModelResponse: sinon.stub().callsFake(async () => {
         callCount++;
         // First N calls (one per source file) → header comment; subsequent → diagram
         return callCount <= SYNTHETIC_FILE_NAMES.length ? headerResponse : diagramResponse;
      }),
      getStreamedModelResponse:                sinon.stub(),
      getModelResponseWithForcedTools:         sinon.stub(),
      getStreamedModelResponseWithForcedTools: sinon.stub(),
      getConstrainedModelResponse:             sinon.stub()
   } as unknown as IChatDriver;
}

/** File reader backed by SYNTHETIC_FILES; throws ENOENT for anything else. */
function makeSyntheticFileReader(extra: Record<string, string> = {}): IFileReader {
   const allFiles = { ...SYNTHETIC_FILES, ...extra };
   return {
      readFile: sinon.stub().callsFake(async (filePath: string) => {
         if (filePath in allFiles) return allFiles[filePath];
         const err: NodeJS.ErrnoException = new Error(`ENOENT: ${filePath}`);
         err.code = 'ENOENT';
         throw err;
      })
   };
}

function makeFileWriter(): sinon.SinonStubbedInstance<IFileWriter> & IFileWriter {
   return { writeFile: sinon.stub().resolves() } as unknown as sinon.SinonStubbedInstance<IFileWriter> & IFileWriter;
}

/** Fake directory reader that returns the synthetic files under FAKE_ROOT. */
function makeDirectoryReader(): IDirectoryReader {
   return {
      listDirectory: sinon.stub().callsFake(async (dirPath: string) => {
         if (dirPath === FAKE_ROOT) return SYNTHETIC_FILE_NAMES;
         return [];
      }),
      isDirectory: sinon.stub().callsFake(async (itemPath: string) => {
         return itemPath === FAKE_ROOT;
      })
   };
}

/** File filter that matches .ts and .tsx by extension. */
const tsFilter: IFileFilter = {
   matches: (_filename: string) => _filename.endsWith('.ts') || _filename.endsWith('.tsx')
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('DocumentationGenerator integration', () => {
   afterEach(() => sinon.restore());

   it('uses real Prompts.json to expand user prompt (confirms prompt schema is valid)', () => {
      const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
      const headerPromptId = 'a1d4e7f2-3b8c-4f0e-9d2a-5c6b7e8f1a2b';
      const prompt = promptRepo.getPrompt(headerPromptId);
      expect(prompt).not.toBeUndefined();
      const expanded = promptRepo.expandUserPrompt(prompt!, {
         moduleSource: 'export const x = 1;',
         wordCount: '150'
      });
      expect(expanded).toContain('export const x = 1;');
      expect(expanded).toContain('150');
   });

   // -------------------------------------------------------------------------
   describe('ModuleHeaderVisitor with real prompts', () => {
      it('writes sentinel markers into every file that has no existing header', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = makeChatDriver();
         const visitor    = new ModuleHeaderVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo
         );
         const filePaths  = Object.keys(SYNTHETIC_FILES);

         await visitor.visit(FAKE_ROOT, filePaths, makeOptions());

         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(filePaths.length);

         const writtenContents: string[] = (writer.writeFile as sinon.SinonStub).args
            .map((a: unknown[]) => a[1] as string);

         for (const content of writtenContents) {
            expect(content).toContain('===Start StrongAI Generated Comment');
            expect(content).toContain('===End StrongAI Generated Comment===');
         }
      });

      it('embeds a valid YYYYMMDD date in each sentinel', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = makeChatDriver();
         const visitor    = new ModuleHeaderVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo
         );
         await visitor.visit(FAKE_ROOT, Object.keys(SYNTHETIC_FILES), makeOptions());

         const writtenContents: string[] = (writer.writeFile as sinon.SinonStub).args
            .map((a: unknown[]) => a[1] as string);

         for (const content of writtenContents) {
            const match = content.match(/===Start StrongAI Generated Comment \((\d{8})\)===/);
            expect(match).not.toBeNull();
            expect(match![1]).toBe('20250115');
         }
      });

      it('skips files whose headers are within the time window', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = makeChatDriver();

         const freshSource = `// ===Start StrongAI Generated Comment (20250112)===\n// Fresh comment.\n// ===End StrongAI Generated Comment===\n${UI_SOURCE}`;
         const reader: IFileReader = {
            readFile: sinon.stub().resolves(freshSource)
         };
         const visitor = new ModuleHeaderVisitor(reader, writer, driver, promptRepo);

         await visitor.visit(FAKE_ROOT, [nodePath.join(FAKE_ROOT, 'UserProfileComponent.tsx')], makeOptions());

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });

      it('does not call LLM or write files when dryRun is enabled', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = makeChatDriver();
         const visitor    = new ModuleHeaderVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo
         );

         await visitor.visit(
            FAKE_ROOT,
            Object.keys(SYNTHETIC_FILES),
            makeOptions({ dryRun: true })
         );

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });
   });

   // -------------------------------------------------------------------------
   describe('C4DiagramVisitor with real prompts', () => {
      it('writes a README containing a Mermaid code fence', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = { getModelResponse: sinon.stub().resolves(FAKE_DIAGRAM) } as unknown as IChatDriver;
         const visitor    = new C4DiagramVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo, [EC4DiagramType.kComponent]
         );

         await visitor.visit(FAKE_ROOT, Object.keys(SYNTHETIC_FILES), makeOptions());

         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(1);
         const [outPath, content] = (writer.writeFile as sinon.SinonStub).firstCall.args as [string, string];
         expect(outPath).toContain('README.StrongAI.Component.md');
         expect(content).toContain('```mermaid');
         expect(content).toContain('<!-- Generated by StrongAIAutoDoc 20250115 -->');
      });

      it('writes an overview section and a key-components section', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = { getModelResponse: sinon.stub().resolves(FAKE_DIAGRAM) } as unknown as IChatDriver;
         const visitor    = new C4DiagramVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo, [EC4DiagramType.kComponent]
         );

         await visitor.visit(FAKE_ROOT, Object.keys(SYNTHETIC_FILES), makeOptions());

         const content = (writer.writeFile as sinon.SinonStub).firstCall.args[1] as string;
         expect(content).toContain('Overview section here.');
         expect(content).toContain('Key components:');
      });

      it('does not call LLM or write files when dryRun is enabled', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer     = makeFileWriter();
         const driver     = { getModelResponse: sinon.stub().resolves(FAKE_DIAGRAM) } as unknown as IChatDriver;
         const visitor    = new C4DiagramVisitor(
            makeSyntheticFileReader(), writer, driver, promptRepo, [EC4DiagramType.kComponent]
         );

         await visitor.visit(
            FAKE_ROOT,
            Object.keys(SYNTHETIC_FILES),
            makeOptions({ dryRun: true })
         );

         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(0);
      });
   });

   // -------------------------------------------------------------------------
   describe('Full pipeline (traverser + both visitors)', () => {
      it('runs header visitor before C4 visitor and writes all outputs', async () => {
         const promptRepo   = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const writer       = makeFileWriter();
         const callOrder: string[] = [];

         const headerDriver = {
            getModelResponse: sinon.stub().callsFake(async () => {
               callOrder.push('header');
               return FAKE_HEADER_COMMENT;
            })
         } as unknown as IChatDriver;

         const diagramDriver = {
            getModelResponse: sinon.stub().callsFake(async () => {
               callOrder.push('diagram');
               return FAKE_DIAGRAM;
            })
         } as unknown as IChatDriver;

         // The header visitor writes files; C4 visitor reads back those (now-modified) files.
         // Use a reader backed by SYNTHETIC_FILES for both visitors.
         const reader = makeSyntheticFileReader();

         const headerVisitor = new ModuleHeaderVisitor(reader, writer, headerDriver, promptRepo);
         const c4Visitor     = new C4DiagramVisitor(reader, writer, diagramDriver, promptRepo, [EC4DiagramType.kComponent]);

         const traverser = new DirectoryTreeTraverser(
            [headerVisitor, c4Visitor],
            makeDirectoryReader(),
            tsFilter
         );

         await traverser.traverse(makeOptions());

         // All header calls should come before any diagram call
         const firstDiagram = callOrder.indexOf('diagram');
         const lastHeader   = callOrder.lastIndexOf('header');
         expect(firstDiagram).toBeGreaterThan(lastHeader);

         // Total writes: 3 source files + 1 README
         expect((writer.writeFile as sinon.SinonStub).callCount).toBe(4);
      });
   });

   // -------------------------------------------------------------------------
   describe('Full pipeline with --header-style jsdoc', () => {
      const JSDOC_OUTPUT = {
         description: null,
         remarks: 'Generated remarks for the module.',
         requires: [],
         provides: [{ symbol: 'Example', what: 'example export' }]
      };

      /** In-memory file store shared by reader and writer, seeded with SYNTHETIC_FILES. */
      function makeMemoryFs(): { reader: IFileReader; writer: IFileWriter; files: Record<string, string> } {
         const files: Record<string, string> = { ...SYNTHETIC_FILES };
         return {
            files,
            reader: {
               readFile: async (filePath: string) => {
                  if (filePath in files) return files[filePath];
                  const err: NodeJS.ErrnoException = new Error(`ENOENT: ${filePath}`);
                  err.code = 'ENOENT';
                  throw err;
               }
            },
            writer: { writeFile: async (filePath: string, content: string) => { files[filePath] = content; } }
         };
      }

      function makeDriver(): IChatDriver {
         return {
            getModelResponse:            sinon.stub().resolves(FAKE_DIAGRAM),
            getConstrainedModelResponse: sinon.stub().resolves(JSDOC_OUTPUT)
         } as unknown as IChatDriver;
      }

      it('writes JSDoc headers, feeds them to the C4 prompt, and is fresh on a second run', async () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const strategy   = HeaderStrategyFactory.create(EHeaderStyle.kJsDoc);
         const memory     = makeMemoryFs();
         const options    = makeOptions({ headerStyle: EHeaderStyle.kJsDoc });

         const run = async (driver: IChatDriver) => {
            const visitors = [
               new ModuleHeaderVisitor(memory.reader, memory.writer, driver, promptRepo, strategy),
               new C4DiagramVisitor(memory.reader, memory.writer, driver, promptRepo, [EC4DiagramType.kComponent], strategy)
            ];
            await new DirectoryTreeTraverser(visitors, makeDirectoryReader(), tsFilter).traverse(options);
         };

         const first = makeDriver();
         await run(first);

         expect((first.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(SYNTHETIC_FILE_NAMES.length);
         for (const name of SYNTHETIC_FILE_NAMES) {
            const written = memory.files[nodePath.join(FAKE_ROOT, name)];
            expect(written.startsWith(`/**${'\n'} * @module ${name.replace(/\.tsx?$/, '')}`)).toBe(true);
            expect(written).toContain('// Copyright (c) 2025, 2026 Jon Verrier');
            expect(written).not.toContain('StrongAI');
         }

         // The real JSDoc prompt expanded without errors and the C4 prompt saw the JSDoc headers.
         const c4UserPrompt = (first.getModelResponse as sinon.SinonStub).firstCall.args[1] as string;
         expect(c4UserPrompt).toContain('@provides Example - example export');

         const second = makeDriver();
         await run(second);
         expect((second.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(0);
      });

      it('expands the real JSDoc prompt with all parameters', () => {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const strategy   = HeaderStrategyFactory.create(EHeaderStyle.kJsDoc);
         const prompt     = promptRepo.getPrompt(strategy.promptId)!;
         const expanded   = promptRepo.expandUserPrompt(prompt, strategy.buildPromptParameters(SERVICE_SOURCE, 150));

         expect(expanded).toContain('export class WorkoutService');
         expect(expanded).toContain('(none)');
         expect(expanded).toContain('150');
         expect(expanded).not.toMatch(/\{(moduleSource|legacySummary|descriptionInstruction|wordCount)\}/);
      });
   });

   // -------------------------------------------------------------------------
   describe('Nested tree with --header-style jsdoc and --rollup', () => {
      const TREE_ROOT    = nodePath.resolve('faketree');
      const SERVICES_DIR = nodePath.join(TREE_ROOT, 'services');
      const DATA_DIR     = nodePath.join(TREE_ROOT, 'data');

      const ROOT_INDEX   = nodePath.join(TREE_ROOT, 'index.ts');
      const SERVICE_FILE = nodePath.join(SERVICES_DIR, 'WorkoutService.ts');
      const REPO_FILE    = nodePath.join(DATA_DIR, 'ExerciseRepository.ts');
      const DESIGN_FILE  = nodePath.join(TREE_ROOT, 'DESIGN.md');

      const LEGACY_SUMMARY = 'Old generated summary of the workout service.';
      const LEGACY_SERVICE_SOURCE = [
         '// Copyright (c) 2025, 2026 Jon Verrier',
         '',
         '// ===Start StrongAI Generated Comment (20250110)===',
         `// ${LEGACY_SUMMARY}`,
         '// ===End StrongAI Generated Comment===',
         '',
         SERVICE_SOURCE.replace('// Copyright (c) 2025, 2026 Jon Verrier\n', '')
      ].join('\n');

      const ROOT_SOURCE = [
         '/**',
         ' * @module index',
         ' * Package entry point, written by a human.',
         ' */',
         "export * from './services/WorkoutService';",
         ''
      ].join('\n');

      const JSDOC_OUTPUT = {
         description: 'Generated description.',
         remarks: '',
         requires: [],
         provides: [{ symbol: 'Thing', what: 'a provided symbol' }]
      };

      const COMPONENT_README = 'README.StrongAI.Component.md';

      interface ITree {
         reader: IFileReader;
         writer: IFileWriter;
         files: Record<string, string>;
         dirs: IDirectoryReader;
      }

      function makeTree(): ITree {
         const files: Record<string, string> = {
            [ROOT_INDEX]:   ROOT_SOURCE,
            [SERVICE_FILE]: LEGACY_SERVICE_SOURCE,
            [REPO_FILE]:    REPO_SOURCE,
            [DESIGN_FILE]:  '# Design\nServices sit above data access.'
         };
         const listing: Record<string, string[]> = {
            [TREE_ROOT]:    ['index.ts', 'services', 'data', 'DESIGN.md'],
            [SERVICES_DIR]: ['WorkoutService.ts'],
            [DATA_DIR]:     ['ExerciseRepository.ts']
         };
         return {
            files,
            reader: {
               readFile: async (filePath: string) => {
                  if (filePath in files) return files[filePath];
                  const err: NodeJS.ErrnoException = new Error(`ENOENT: ${filePath}`);
                  err.code = 'ENOENT';
                  throw err;
               }
            },
            writer: { writeFile: async (filePath: string, content: string) => { files[filePath] = content; } },
            dirs: {
               listDirectory: async (dirPath: string) => listing[dirPath] ?? [],
               isDirectory: async (itemPath: string) => itemPath in listing
            }
         };
      }

      function makeDriver(): IChatDriver {
         return {
            getModelResponse:            sinon.stub().resolves(FAKE_DIAGRAM),
            getConstrainedModelResponse: sinon.stub().resolves(JSDOC_OUTPUT)
         } as unknown as IChatDriver;
      }

      function treeOptions(overrides?: Partial<IDocGenOptions>): IDocGenOptions {
         return makeTestDocGenOptions({
            rootDir: TREE_ROOT,
            fileSpecs: ['*.ts', '*.tsx'],
            timeWindow: ETimeWindow.kOneWeek,
            c4DiagramTypes: [EC4DiagramType.kComponent],
            rollup: true,
            hasSubdirectorySources: true,
            headerStyle: EHeaderStyle.kJsDoc,
            ...overrides
         });
      }

      async function runPipeline(tree: ITree, driver: IChatDriver, options: IDocGenOptions): Promise<void> {
         const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
         const strategy   = HeaderStrategyFactory.create(EHeaderStyle.kJsDoc);
         const visitors = [
            new ModuleHeaderVisitor(tree.reader, tree.writer, driver, promptRepo, strategy),
            new C4DiagramVisitor(tree.reader, tree.writer, driver, promptRepo, [EC4DiagramType.kComponent], strategy),
            new RollupC4Visitor(tree.reader, tree.writer, driver, promptRepo, [EC4DiagramType.kComponent], ['*.ts', '*.tsx'], strategy)
         ];
         await new DirectoryTreeTraverser(visitors, tree.dirs, tsFilter).traverse(options);
      }

      /** User prompts sent through getModelResponse whose text contains the marker. */
      function promptsContaining(driver: IChatDriver, marker: string): string[] {
         return (driver.getModelResponse as sinon.SinonStub).getCalls()
            .map(call => call.args[1] as string)
            .filter(text => text.includes(marker));
      }

      it('writes JSDoc headers everywhere, per-directory C4 in subdirectories, and a rollup at the root', async () => {
         const tree   = makeTree();
         const driver = makeDriver();
         await runPipeline(tree, driver, treeOptions());

         // Headers: one structured call per source file; the human root description is kept.
         expect((driver.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(3);
         expect(tree.files[ROOT_INDEX]).toContain(' * Package entry point, written by a human.');
         expect(tree.files[ROOT_INDEX]).not.toContain('Generated description.');
         expect(tree.files[REPO_FILE].startsWith('/**\n * @module ExerciseRepository\n * Generated description.')).toBe(true);

         // Per-directory C4 in subdirectories only; the root gets the rollup instead.
         expect(tree.files[nodePath.join(SERVICES_DIR, COMPONENT_README)]).toContain('```mermaid');
         expect(tree.files[nodePath.join(DATA_DIR, COMPONENT_README)]).toContain('```mermaid');
         expect(tree.files[nodePath.join(TREE_ROOT, COMPONENT_README)]).toContain('```mermaid');
         expect(promptsContaining(driver, '<moduleHeaders>')).toHaveLength(2);

         // The rollup prompt saw subdirectory READMEs, the root file's JSDoc header and the design doc.
         const rollupPrompts = promptsContaining(driver, '<subdirectorySummaries>');
         expect(rollupPrompts).toHaveLength(1);
         expect(rollupPrompts[0]).toContain('## (root)');
         expect(rollupPrompts[0]).toContain('@module index');
         expect(rollupPrompts[0]).toContain('@provides Thing - a provided symbol');
         expect(rollupPrompts[0]).toContain('Services sit above data access.');
      });

      it('migrates a legacy sentinel header, giving its text to the LLM as background', async () => {
         const tree   = makeTree();
         const driver = makeDriver();
         const log    = sinon.stub(console, 'log');
         await runPipeline(tree, driver, treeOptions());

         const constrained = driver.getConstrainedModelResponse as sinon.SinonStub;
         const servicePrompt = constrained.getCalls()
            .map(call => call.args[1] as string)
            .find(text => text.includes('export class WorkoutService'))!;
         expect(servicePrompt).toContain(LEGACY_SUMMARY);

         const migrated = tree.files[SERVICE_FILE];
         expect(migrated).not.toContain('StrongAI');
         expect(migrated).toContain('// Copyright (c) 2025, 2026 Jon Verrier');
         expect(migrated).toContain(' * @module WorkoutService');
         expect(log.calledWithMatch(`replaced legacy sentinel header with JSDoc: ${SERVICE_FILE}`)).toBe(true);
      });

      it('makes no header or per-directory C4 calls on a second run the same day', async () => {
         const tree = makeTree();
         await runPipeline(tree, makeDriver(), treeOptions());
         const afterFirst = { ...tree.files };

         const second = makeDriver();
         await runPipeline(tree, second, treeOptions());

         expect((second.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect(promptsContaining(second, '<moduleHeaders>')).toHaveLength(0);
         expect(promptsContaining(second, '<subdirectorySummaries>')).toHaveLength(0);
         for (const file of [ROOT_INDEX, SERVICE_FILE, REPO_FILE]) {
            expect(tree.files[file]).toBe(afterFirst[file]);
         }
      });

      it('refreshes only the edited file header after a code change', async () => {
         const tree = makeTree();
         await runPipeline(tree, makeDriver(), treeOptions());
         tree.files[REPO_FILE] = tree.files[REPO_FILE].replace('return null;', 'return undefined ?? null;');

         const second = makeDriver();
         await runPipeline(tree, second, treeOptions());

         const constrained = second.getConstrainedModelResponse as sinon.SinonStub;
         expect(constrained.callCount).toBe(1);
         expect(constrained.firstCall.args[1]).toContain('export class ExerciseRepository');
      });

      it('regenerates the root rollup when a root file header changes', async () => {
         const tree = makeTree();
         await runPipeline(tree, makeDriver(), treeOptions());
         tree.files[ROOT_INDEX] = tree.files[ROOT_INDEX].replace("export * from", "export * as svc from");

         const second = makeDriver();
         await runPipeline(tree, second, treeOptions());

         expect((second.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(1);
         expect(promptsContaining(second, '<subdirectorySummaries>')).toHaveLength(1);
      });

      it('changes nothing and calls no LLM in dry-run mode, logging the reason per file', async () => {
         const tree   = makeTree();
         const before = { ...tree.files };
         const driver = makeDriver();
         const log    = sinon.stub(console, 'log');
         await runPipeline(tree, driver, treeOptions({ dryRun: true }));

         expect(tree.files).toEqual(before);
         expect((driver.getConstrainedModelResponse as sinon.SinonStub).callCount).toBe(0);
         expect((driver.getModelResponse as sinon.SinonStub).callCount).toBe(0);
         for (const file of [ROOT_INDEX, SERVICE_FILE, REPO_FILE]) {
            expect(log.calledWithMatch(`would update module header (missing): ${file}`)).toBe(true);
         }
      });
   });
});
