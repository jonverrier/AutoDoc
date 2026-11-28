/**
 * @module ModuleHeaderVisitor
 * Directory visitor that generates and inserts LLM-authored header comments into
 * TypeScript source files. The header format, freshness rule and prompt come from an
 * injected IModuleHeaderStrategy; existing file content is preserved.
 *
 * @remarks Files are processed sequentially. Dry runs still read files and assess staleness, but
 * skip prompt lookup, model calls and writes. Structured model responses are requested only when
 * the strategy supplies a schema. A null source from header application suppresses writing. Missing
 * prompts and other uncaught errors stop the visit.
 * @requires @jonverrier/prompt-repository - Supplies model response verbosity and the error used
 * when a prompt is unavailable.
 * @requires ./DocGenTypes - Supplies visitor scheduling priority and the shared dry-run log prefix.
 * @requires ./ModuleHeaderStrategy - Supplies stale-reason values used to label dry-run updates.
 * @requires ./SentinelHeaderStrategy - Supplies the default header strategy.
 * @provides ModuleHeaderVisitor - Directory visitor that coordinates file access, prompt expansion
 * and model calls through an injected header strategy.
 * @autodoc 2026-11-28 src=4c2b2c4e
 */
// Copyright (c) 2025, 2026 Jon Verrier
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
