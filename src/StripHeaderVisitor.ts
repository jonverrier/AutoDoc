/**
 * @module StripHeaderVisitor
 * Directory visitor for strip mode (`--strip-headers`). Removes legacy StrongAI sentinel
 * header blocks from TypeScript source files without any LLM call, and reports a summary
 * when the traversal finishes.
 *
 * @remarks Files are processed sequentially. Counters accumulate across visits on the same
 * instance. Read and write failures propagate and stop processing; a failed write does not increase
 * strippedCount.
 * @requires ./DocGenTypes - Supplies the visitor priority and shared dry-run log prefix.
 * @requires ./ModuleHeaderExtract - Supplies removeModuleHeaderBlocks to detect and remove sentinel
 * blocks and flag unclosed sentinels.
 * @provides StripHeaderVisitor - Implements IDirectoryVisitor for the strip-mode traversal, with
 * injected file access and scan and removal counts.
 * @autodoc 2026-11-28 src=0856f953
 */
// Copyright (c) 2025, 2026 Jon Verrier

import {
   EVisitorPriority,
   DRY_RUN_LOG_PREFIX,
   IDocGenOptions,
   IFileReader,
   IFileWriter,
   IDirectoryVisitor
} from './DocGenTypes';
import { removeModuleHeaderBlocks } from './ModuleHeaderExtract';

/** Prefix for warning lines written to stderr. */
const WARNING_LOG_PREFIX = 'auto-doc: warning:';

/**
 * Directory visitor that removes StrongAI sentinel header blocks.
 * Priority: EVisitorPriority.kFirst. Used alone; VisitorFactory registers no other visitors in strip mode.
 *
 * For each .ts/.tsx file it:
 *   1. Reads the file and removes all sentinel blocks, restoring the surrounding blank lines.
 *   2. Leaves files without a sentinel block untouched (no write, so modification times are kept).
 *   3. Leaves files with an unclosed opening sentinel untouched and logs a warning.
 *   4. In dry-run mode, logs the files it would change instead of writing them.
 */
export class StripHeaderVisitor implements IDirectoryVisitor {
   readonly priority = EVisitorPriority.kFirst;
   readonly fileSpecs = ['*.ts', '*.tsx'];

   private filesScanned  = 0;
   private filesStripped = 0;

   /**
    * @param fileReader - IFileReader implementation (inject mock for tests)
    * @param fileWriter - IFileWriter implementation (inject mock for tests)
    */
   constructor(
      private readonly fileReader: IFileReader,
      private readonly fileWriter: IFileWriter
   ) {}

   async visit(directoryPath: string, filePaths: string[], options: IDocGenOptions): Promise<void> {
      for (const filePath of filePaths) {
         await this.processFile(filePath, options);
      }
   }

   /**
    * Logs a one-line summary of the run.
    */
   async finalize(options: IDocGenOptions): Promise<void> {
      const verb = options.dryRun ? 'Would strip' : 'Stripped';
      console.log(`${verb} module headers from ${this.filesStripped} of ${this.filesScanned} files`);
   }

   /** Number of files that had (or, in dry-run mode, would have had) header blocks removed. */
   get strippedCount(): number {
      return this.filesStripped;
   }

   /** Number of files examined. */
   get scannedCount(): number {
      return this.filesScanned;
   }

   private async processFile(filePath: string, options: IDocGenOptions): Promise<void> {
      this.filesScanned++;
      const source = await this.fileReader.readFile(filePath);
      const result = removeModuleHeaderBlocks(source);

      if (result.unclosed) {
         console.warn(`${WARNING_LOG_PREFIX} unclosed module header sentinel, file left unchanged: ${filePath}`);
         return;
      }

      if (result.removedCount === 0) {
         return;
      }

      if (options.dryRun) {
         console.log(`${DRY_RUN_LOG_PREFIX} would strip module header: ${filePath}`);
         this.filesStripped++;
         return;
      }

      // Count only after the write succeeds, so a failed write is not reported as stripped.
      await this.fileWriter.writeFile(filePath, result.source);
      this.filesStripped++;
   }
}
