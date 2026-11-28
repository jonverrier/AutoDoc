/**
 * @module C4DiagramVisitor
 * Directory visitor that generates C4 architecture diagrams in Mermaid format.
 * Runs after ModuleHeaderVisitor (priority kSecond) so that file headers are
 * up-to-date before being used as input to the diagram prompt.
 * Writes README.StrongAI.Component.md and/or README.StrongAI.Context.md into
 * each visited directory, scaling the word counts non-linearly with file count.
 *
 * @remarks Rollup mode skips the root when subdirectories contain sources. Fresh outputs bypass
 * model calls; dry runs still read inputs and check freshness. Requested diagram types run
 * sequentially. Missing prompts raise InvalidOperationError. Header extraction is delegated to an
 * injectable strategy, with SentinelHeaderStrategy as the default.
 * @requires path - Normalizes directory paths and constructs input labels and output paths.
 * @requires @jonverrier/prompt-repository - Supplies response verbosity and the error raised when a
 * prompt is unavailable.
 * @requires ./DocGenTypes - Supplies diagram types, visitor priority and the dry-run log prefix.
 * @requires ./PromptIds - Identifies the prompts for component and context diagrams.
 * @requires ./C4ReadmeUtils - Determines output filenames, checks freshness and creates generation
 * datestamps.
 * @requires ./SentinelHeaderStrategy - Provides the default module-header extraction strategy.
 * @provides C4DiagramVisitor - Implements IDirectoryVisitor to generate requested C4 documentation
 * using injected file access, prompt lookup and model services.
 * @autodoc 2026-11-28 src=30abfd9f
 */
// Copyright (c) 2025, 2026 Jon Verrier
import * as path from 'path';
import {
   IPrompt,
   EModel,
   EModelProvider,
   EVerbosity,
   IChatDriver,
   IPromptRepository,
   InvalidOperationError
} from '@jonverrier/prompt-repository';

import {
   EC4DiagramType,
   EVisitorPriority,
   DRY_RUN_LOG_PREFIX,
   IDocGenOptions,
   IFileReader,
   IFileWriter,
   IDirectoryVisitor
} from './DocGenTypes';

import { c4ComponentDiagramPromptId, c4ContextDiagramPromptId } from './PromptIds';
import {
   getC4OutputFilename,
   buildReadmeDatestamp,
   isReadmeOutputStale
} from './C4ReadmeUtils';
import { IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { computeDiagramBudget, generateDiagramWithinBudget } from './C4DiagramBudget';
import { SentinelHeaderStrategy } from './SentinelHeaderStrategy';

// Word-count scaling constants for section lengths.
const C4_INTRO_BASE_WORD_COUNT  = 60;
const C4_DETAIL_BASE_WORD_COUNT = 80;
const C4_WORDS_PER_ROOT_FILE    = 20;
const C4_INTRO_FRACTION         = 0.4;  // 40% intro, 60% detail

/** Prefix for warning lines written to stderr. */
const WARNING_LOG_PREFIX = 'auto-doc: warning:';

// Maps EC4DiagramType to its prompt ID.
const C4_PROMPT_IDS: Record<EC4DiagramType, string> = {
   [EC4DiagramType.kComponent]: c4ComponentDiagramPromptId,
   [EC4DiagramType.kContext]:   c4ContextDiagramPromptId,
};

/**
 * Directory visitor that generates C4 architecture diagram Markdown files.
 * Priority: EVisitorPriority.kSecond — runs after ModuleHeaderVisitor.
 */
export class C4DiagramVisitor implements IDirectoryVisitor {
   readonly priority = EVisitorPriority.kSecond;
   readonly fileSpecs = ['*.ts', '*.tsx'];

   /**
    * @param fileReader - IFileReader implementation (inject mock for tests)
    * @param fileWriter - IFileWriter implementation (inject mock for tests)
    * @param chatDriver - IChatDriver implementation (inject mock for tests)
    * @param promptRepo - IPromptRepository implementation (inject mock for tests)
    * @param diagramTypes - Which diagram types to generate
    * @param headerStrategy - Header style used to read module headers; defaults to the sentinel style
    */
   constructor(
      private readonly fileReader: IFileReader,
      private readonly fileWriter: IFileWriter,
      private readonly chatDriver: IChatDriver,
      private readonly promptRepo: IPromptRepository,
      private readonly diagramTypes: EC4DiagramType[],
      readonly headerStrategy: IModuleHeaderStrategy = new SentinelHeaderStrategy()
   ) {}

   async visit(directoryPath: string, filePaths: string[], options: IDocGenOptions): Promise<void> {
      if (options.rollup && options.hasSubdirectorySources) {
         const normalizedRoot = path.resolve(options.rootDir);
         const normalizedDir  = path.resolve(directoryPath);
         if (normalizedDir === normalizedRoot) {
            return;
         }
      }

      // Collect the header blocks (or full source) for all files in this directory.
      const moduleHeaders = await this.collectHeaders(filePaths);
      const { introWords, detailWords } = this.computeWordCounts(filePaths.length);

      // Generate each requested diagram type sequentially.
      for (const diagramType of this.diagramTypes) {
         await this.generateDiagram(
            directoryPath,
            diagramType,
            moduleHeaders,
            filePaths.length,
            introWords,
            detailWords,
            options
         );
      }
   }

   /**
    * Reads each file and extracts its module header via the header strategy (or falls back to full source).
    * Returns a single concatenated string used as the LLM prompt input.
    */
   private async collectHeaders(filePaths: string[]): Promise<string> {
      const parts: string[] = [];
      for (const filePath of filePaths) {
         const source = await this.fileReader.readFile(filePath);
         const header = this.headerStrategy.extractHeader(source);
         const label  = path.basename(filePath);
         parts.push(`### ${label}\n${header}`);
      }
      return parts.join('\n\n');
   }

   /**
    * Generates and writes a single C4 diagram type for a directory.
    */
   private async generateDiagram(
      directoryPath: string,
      diagramType: EC4DiagramType,
      moduleHeaders: string,
      fileCount: number,
      introWords: number,
      detailWords: number,
      options: IDocGenOptions
   ): Promise<void> {
      const outputFilename = getC4OutputFilename(options, diagramType);
      const outputPath     = path.join(directoryPath, outputFilename);

      // Check if the existing output file is still fresh.
      let existingContent: string | null = null;
      try {
         existingContent = await this.fileReader.readFile(outputPath);
      } catch {
         // File does not exist yet — need to generate.
      }

      if (!isReadmeOutputStale(existingContent, options)) {
         return; // Fresh — skip generation.
      }

      if (options.dryRun) {
         console.log(`${DRY_RUN_LOG_PREFIX} would write ${outputPath}`);
         return;
      }

      // Look up the prompt.
      const promptId = C4_PROMPT_IDS[diagramType];
      const prompt   = this.promptRepo.getPrompt(promptId);
      if (!prompt) {
         throw new InvalidOperationError(`Prompt not found: ${promptId}`);
      }

      // Build the LLM call; regenerate once with feedback if the diagram is too large to read.
      const budget       = computeDiagramBudget(diagramType, fileCount);
      const systemPrompt = this.promptRepo.expandSystemPrompt(prompt, {});
      const result = await generateDiagramWithinBudget(
         revisionNote => this.chatDriver.getModelResponse(
            systemPrompt,
            this.promptRepo.expandUserPrompt(prompt, {
               moduleHeaders,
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
         console.warn(`${WARNING_LOG_PREFIX} diagram has ${result.size.elements} elements and ` +
            `${result.size.relationships} relationships (limits ${budget.maxElements} and ${budget.maxRelationships}): ${outputPath}`);
      }

      await this.fileWriter.writeFile(outputPath, buildReadmeDatestamp(options.jobStartedAt) + result.text);
   }

   /**
    * Extracts the module header from a source file using the header strategy.
    * Falls back to the full source if no header is present.
    */
   extractHeaderBlock(source: string): string {
      return this.headerStrategy.extractHeader(source);
   }

   /**
    * Computes scaled intro and detail word counts based on number of files.
    * Uses a square-root curve so larger directories get longer docs, but not linearly.
    */
   computeWordCounts(fileCount: number): { introWords: number; detailWords: number } {
      const totalWords   = C4_INTRO_BASE_WORD_COUNT + C4_DETAIL_BASE_WORD_COUNT
                         + Math.floor(Math.sqrt(fileCount) * C4_WORDS_PER_ROOT_FILE);
      const introWords   = Math.floor(totalWords * C4_INTRO_FRACTION);
      const detailWords  = totalWords - introWords;
      return { introWords, detailWords };
   }

   /**
    * Returns the output filename for a given C4 diagram type.
    */
   outputFilename(type: EC4DiagramType, options: IDocGenOptions): string {
      return getC4OutputFilename(options, type);
   }

   /**
    * Returns true if the existing README content is absent or older than the time window.
    */
   isOutputStale(existingContent: string | null, options: IDocGenOptions): boolean {
      return isReadmeOutputStale(existingContent, options);
   }
}
