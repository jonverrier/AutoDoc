/**
 * @module ModuleHeaderVisitor
 * Directory visitor that generates and inserts LLM-authored header comments into
 * TypeScript source files. The header format, freshness rule and prompt come from an
 * injected IModuleHeaderStrategy; existing file content is preserved.
 */
// Copyright (c) 2025, 2026 Jon Verrier

// ===Start StrongAI Generated Comment (20260219)===
// Generates and maintains LLM-authored header comment blocks for TypeScript files. Scans .ts and .tsx files, detects existing StrongAI sentinel headers with embedded YYYYMMDD dates, evaluates staleness against a configurable time window, and replaces or inserts fresh headers while preserving file content.
//
// Main export: ModuleHeaderVisitor implements IDirectoryVisitor with priority kFirst. visit iterates files and delegates to processFile, which reads the file, checks staleness, fetches a prompt by moduleHeaderCommentPromptId, invokes the LLM via IChatDriver, strips any existing sentinel block, and inserts a new header after the @module block or copyright (or shebang if neither).
//
// Key helpers: findInsertionPoint (after @module/copyright/shebang), stripGeneratedHeader (removes blocks including merged sentinels), buildNewHeader, extractHeaderDate, isStale.
// ===End StrongAI Generated Comment===

import {
   EVerbosity,
   IChatDriver,
   IPromptRepository,
   InvalidOperationError
} from '@jonverrier/prompt-repository';

import {
   EVisitorPriority,
   DRY_RUN_LOG_PREFIX,
   IDocGenOptions,
   IFileReader,
   IFileWriter,
   IDirectoryVisitor
} from './DocGenTypes';

import { EHeaderStaleReason, IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { SentinelHeaderStrategy } from './SentinelHeaderStrategy';

/** Prefixes for warning and informational log lines. */
const WARNING_LOG_PREFIX = 'auto-doc: warning:';
const INFO_LOG_PREFIX    = 'auto-doc:';

/** Dry-run labels for each stale reason. */
const STALE_REASON_LABELS: Record<EHeaderStaleReason, string> = {
   [EHeaderStaleReason.kMissing]: 'missing',
   [EHeaderStaleReason.kExpired]: 'expired',
   [EHeaderStaleReason.kChanged]: 'changed'
};

/**
 * Directory visitor that generates module-level header comments using an LLM.
 * Priority: EVisitorPriority.kFirst — runs before the C4 diagram visitor so that
 * headers are up-to-date when diagrams are built.
 *
 * The header format is delegated to an IModuleHeaderStrategy. For each .ts/.tsx file it:
 *   1. Reads the file.
 *   2. Asks the strategy whether the header is missing or stale.
 *   3. If so, calls the LLM with the strategy's prompt and parameters, and writes back
 *      the source returned by the strategy's applyHeader().
 *   4. If the header is fresh, skips the file.
 */
export class ModuleHeaderVisitor implements IDirectoryVisitor {
   readonly priority = EVisitorPriority.kFirst;
   readonly fileSpecs = ['*.ts', '*.tsx'];

   /**
    * @param fileReader - IFileReader implementation (inject mock for tests)
    * @param fileWriter - IFileWriter implementation (inject mock for tests)
    * @param chatDriver - IChatDriver implementation (inject mock for tests)
    * @param promptRepo - IPromptRepository implementation (inject mock for tests)
    * @param headerStrategy - Header style; defaults to the sentinel style
    */
   constructor(
      private readonly fileReader: IFileReader,
      private readonly fileWriter: IFileWriter,
      private readonly chatDriver: IChatDriver,
      private readonly promptRepo: IPromptRepository,
      readonly headerStrategy: IModuleHeaderStrategy = new SentinelHeaderStrategy()
   ) {}

   async visit(directoryPath: string, filePaths: string[], options: IDocGenOptions): Promise<void> {
      for (const filePath of filePaths) {
         await this.processFile(filePath, options);
      }
   }

   /**
    * Processes a single file: check staleness, call LLM if needed, rewrite file.
    */
   private async processFile(filePath: string, options: IDocGenOptions): Promise<void> {
      const source = await this.fileReader.readFile(filePath);

      const staleReason = this.headerStrategy.staleReason(source, options);
      if (staleReason === null) {
         // Header is present and fresh — skip
         return;
      }

      if (options.dryRun) {
         console.log(`${DRY_RUN_LOG_PREFIX} would update module header (${STALE_REASON_LABELS[staleReason]}): ${filePath}`);
         return;
      }

      // Get the prompt
      const promptId = this.headerStrategy.promptId;
      const prompt = this.promptRepo.getPrompt(promptId);
      if (!prompt) {
         throw new InvalidOperationError(`Prompt not found: ${promptId}`);
      }

      // Call the LLM
      const systemPrompt = this.promptRepo.expandSystemPrompt(prompt, {});
      const userPrompt   = this.promptRepo.expandUserPrompt(
         prompt,
         this.headerStrategy.buildPromptParameters(source, this.headerStrategy.targetWordCount)
      );
      const schema = this.headerStrategy.outputSchema;
      const llmOutput: unknown = schema
         ? await this.chatDriver.getConstrainedModelResponse<unknown>(
            systemPrompt,
            userPrompt,
            EVerbosity.kMedium,
            schema,
            null
         )
         : await this.chatDriver.getModelResponse(
            systemPrompt,
            userPrompt,
            EVerbosity.kMedium
         );

      // Build and write the updated file
      const result = this.headerStrategy.applyHeader(source, llmOutput, options.jobStartedAt, filePath);
      for (const warning of result.warnings) {
         console.warn(`${WARNING_LOG_PREFIX} ${warning}: ${filePath}`);
      }
      if (result.source === null) {
         return;
      }
      for (const note of result.notes) {
         console.log(`${INFO_LOG_PREFIX} ${note}: ${filePath}`);
      }
      await this.fileWriter.writeFile(filePath, result.source);
   }
}
