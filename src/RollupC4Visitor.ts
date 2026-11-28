/**
 * @module RollupC4Visitor
 * Directory visitor that accumulates per-directory StrongAI C4 README files during
 * traversal and synthesizes higher-level summaries at the scan root in finalize().
 *
 * @remarks Runs at third visitor priority. Regeneration depends on input hashes and freshness
 * settings. Root headers and optional design context influence both prompts and hashes. Missing
 * child README files are ignored; diagram types without child inputs produce no output. Dry runs
 * skip model calls and writes. Missing prompts raise InvalidOperationError. Word targets grow with
 * the square root of input section count.
 * @requires path - Resolves traversal paths and constructs output paths and section labels.
 * @requires @jonverrier/prompt-repository - Supplies model verbosity and the error raised for
 * missing rollup prompts.
 * @requires ./DocGenTypes - Defines diagram types, visitor priority and the dry-run log prefix.
 * @requires ./C4ReadmeUtils - Determines output filenames, checks freshness and builds provenance
 * stamps.
 * @requires ./SentinelHeaderStrategy - Provides the default strategy for extracting root module
 * headers.
 * @requires ./PromptIds - Identifies component and context rollup prompts.
 * @requires ./DesignContextUtils - Loads optional design context and formats it for rollup prompts.
 * @provides RollupC4Visitor - Directory visitor that generates root-level C4 rollups through
 * injected file, prompt and model services.
 * @autodoc 2026-11-28 src=f32deb3f
 */
// Copyright (c) 2025, 2026 Jon Verrier

import * as path from 'path';
import {
   IChatDriver,
   IPromptRepository,
   InvalidOperationError,
   EVerbosity
} from '@jonverrier/prompt-repository';

import {
   EC4DiagramType,
   EVisitorPriority,
   DRY_RUN_LOG_PREFIX,
   IDocGenOptions,
   IDirectoryVisitor,
   IFileReader,
   IFileWriter
} from './DocGenTypes';
import {
   getC4OutputFilename,
   buildReadmeDatestamp,
   buildRollupInputsStamp,
   computeRollupInputsHash,
   isRollupOutputStale
} from './C4ReadmeUtils';
import { IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { computeDiagramBudget, generateDiagramWithinBudget } from './C4DiagramBudget';
import { SentinelHeaderStrategy } from './SentinelHeaderStrategy';
import { c4ComponentRollupPromptId, c4ContextRollupPromptId } from './PromptIds';
import {
   formatDesignContextForPrompt,
   IDesignContext,
   loadDesignContext
} from './DesignContextUtils';

/** Base word counts for rollup overview and detail sections. */
const ROLLUP_INTRO_BASE_WORD_COUNT  = 80;
const ROLLUP_DETAIL_BASE_WORD_COUNT = 120;
const ROLLUP_WORDS_PER_SUBDIR       = 25;
const ROLLUP_INTRO_FRACTION         = 0.4;

/** Prefix for warning lines written to stderr. */
const WARNING_LOG_PREFIX = 'auto-doc: warning:';

/** Label used for root-level module headers in rollup prompts. */
const ROOT_MODULE_HEADERS_SECTION = '(root)';

/** Maps EC4DiagramType to its rollup prompt ID. */
const ROLLUP_PROMPT_IDS: Record<EC4DiagramType, string> = {
   [EC4DiagramType.kComponent]: c4ComponentRollupPromptId,
   [EC4DiagramType.kContext]:   c4ContextRollupPromptId,
};

/** One subdirectory README collected during traversal. */
interface IAccumulatedReadme {
   relativeDir: string;
   diagramType: EC4DiagramType;
   content: string;
}

/**
 * Accumulates child-directory README.StrongAI.*.md files and writes rollup summaries
 * at the scan root when finalize() runs.
 */
export class RollupC4Visitor implements IDirectoryVisitor {
   readonly priority = EVisitorPriority.kThird;
   readonly fileSpecs: string[];

   private readonly accumulated: IAccumulatedReadme[] = [];
   private rootFilePaths: string[] = [];

   /**
    * @param fileReader - IFileReader implementation
    * @param fileWriter - IFileWriter implementation
    * @param chatDriver - IChatDriver implementation
    * @param promptRepo - IPromptRepository implementation
    * @param diagramTypes - Which diagram types to roll up
    * @param fileSpecs - Source file globs shared with other visitors
    * @param headerStrategy - Header style used to read root module headers; defaults to the sentinel style
    */
   constructor(
      private readonly fileReader: IFileReader,
      private readonly fileWriter: IFileWriter,
      private readonly chatDriver: IChatDriver,
      private readonly promptRepo: IPromptRepository,
      private readonly diagramTypes: EC4DiagramType[],
      fileSpecs: string[],
      readonly headerStrategy: IModuleHeaderStrategy = new SentinelHeaderStrategy()
   ) {
      this.fileSpecs = fileSpecs;
   }

   async visit(directoryPath: string, filePaths: string[], options: IDocGenOptions): Promise<void> {
      const normalizedRoot = path.resolve(options.rootDir);
      const normalizedDir  = path.resolve(directoryPath);

      if (normalizedDir === normalizedRoot) {
         this.rootFilePaths = filePaths;
         return;
      }

      const relativeDir = path.relative(normalizedRoot, normalizedDir);
      for (const diagramType of this.diagramTypes) {
         const readmePath = path.join(directoryPath, getC4OutputFilename(options, diagramType));
         let content: string | null = null;
         try {
            content = await this.fileReader.readFile(readmePath);
         } catch {
            continue;
         }
         this.accumulated.push({ relativeDir, diagramType, content });
      }
   }

   async finalize(options: IDocGenOptions): Promise<void> {
      if (this.accumulated.length === 0) {
         console.log('Rollup skipped: no subdirectory README.StrongAI.*.md files found.');
         return;
      }

      const rootModuleHeaders = await this.collectRootModuleHeaders();
      const designContext = await this.loadDesignContextForRollup(options);

      for (const diagramType of this.diagramTypes) {
         await this.generateRollup(
            options.rootDir,
            diagramType,
            options,
            rootModuleHeaders,
            designContext
         );
      }
   }

   /**
    * Computes scaled intro and detail word counts based on input section count.
    * @param inputSectionCount - Number of subdirectory and root input sections
    * @returns Intro and detail word targets
    */
   computeWordCounts(inputSectionCount: number): { introWords: number; detailWords: number } {
      const totalWords  = ROLLUP_INTRO_BASE_WORD_COUNT + ROLLUP_DETAIL_BASE_WORD_COUNT
                        + Math.floor(Math.sqrt(inputSectionCount) * ROLLUP_WORDS_PER_SUBDIR);
      const introWords  = Math.floor(totalWords * ROLLUP_INTRO_FRACTION);
      const detailWords = totalWords - introWords;
      return { introWords, detailWords };
   }

   private async collectRootModuleHeaders(): Promise<string> {
      if (this.rootFilePaths.length === 0) {
         return '';
      }

      const parts: string[] = [];
      for (const filePath of this.rootFilePaths) {
         const source = await this.fileReader.readFile(filePath);
         parts.push(`### ${path.basename(filePath)}\n${this.headerStrategy.extractHeader(source)}`);
      }

      return parts.length > 0
         ? `## ${ROOT_MODULE_HEADERS_SECTION}\n${parts.join('\n\n')}`
         : '';
   }

   private async loadDesignContextForRollup(options: IDocGenOptions): Promise<IDesignContext | null> {
      return loadDesignContext(this.fileReader, options.rootDir, options.designFile);
   }

   private async generateRollup(
      rootDir: string,
      diagramType: EC4DiagramType,
      options: IDocGenOptions,
      rootModuleHeaders: string,
      designContext: IDesignContext | null
   ): Promise<void> {
      const entries = this.accumulated.filter(entry => entry.diagramType === diagramType);
      if (entries.length === 0) {
         return;
      }

      const outputPath = path.join(rootDir, getC4OutputFilename(options, diagramType));
      let existingContent: string | null = null;
      try {
         existingContent = await this.fileReader.readFile(outputPath);
      } catch {
         // File does not exist yet.
      }

      const designContextForPrompt = formatDesignContextForPrompt(designContext);
      const subdirectorySummaries = entries
         .map(entry => `## ${entry.relativeDir}\n${entry.content}`)
         .join('\n\n');
      // Regenerate only when what the rollup summarises has changed (or the time window has expired).
      const inputsHash = computeRollupInputsHash([
         diagramType,
         subdirectorySummaries,
         rootModuleHeaders,
         designContextForPrompt
      ]);
      if (!isRollupOutputStale(existingContent, inputsHash, options)) {
         return;
      }

      if (options.dryRun) {
         console.log(`${DRY_RUN_LOG_PREFIX} would write rollup ${outputPath}`);
         return;
      }

      const promptId = ROLLUP_PROMPT_IDS[diagramType];
      const prompt   = this.promptRepo.getPrompt(promptId);
      if (!prompt) {
         throw new InvalidOperationError(`Prompt not found: ${promptId}`);
      }

      const inputSectionCount = entries.length
         + (rootModuleHeaders ? 1 : 0)
         + (designContextForPrompt ? 1 : 0);
      const { introWords, detailWords } = this.computeWordCounts(inputSectionCount);

      const budget       = computeDiagramBudget(diagramType, inputSectionCount);
      const systemPrompt = this.promptRepo.expandSystemPrompt(prompt, {});
      const result = await generateDiagramWithinBudget(
         revisionNote => this.chatDriver.getModelResponse(
            systemPrompt,
            this.promptRepo.expandUserPrompt(prompt, {
               subdirectorySummaries,
               rootModuleHeaders,
               designContext: designContextForPrompt,
               introWordCount: String(introWords),
               detailWordCount: String(detailWords),
               maxElements: String(budget.maxElements),
               maxRelationships: String(budget.maxRelationships),
               revisionNote
            }),
            EVerbosity.kMedium
         ),
         budget
      );
      if (result.overBudget && result.size) {
         console.warn(`${WARNING_LOG_PREFIX} rollup diagram has ${result.size.elements} elements and ` +
            `${result.size.relationships} relationships (limits ${budget.maxElements} and ${budget.maxRelationships}): ${outputPath}`);
      }

      await this.fileWriter.writeFile(
         outputPath,
         buildReadmeDatestamp(options.jobStartedAt) + buildRollupInputsStamp(inputsHash) + result.text
      );
   }
}
