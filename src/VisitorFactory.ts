/**
 * @module VisitorFactory
 * Static factory that constructs production-wired IDirectoryVisitor instances
 * and provides production implementations of IFileReader and IFileWriter.
 * Call VisitorFactory.createAll(options) from the CLI entry point to obtain
 * the full visitor list ready for the DirectoryTreeTraverser.
 *
 * @remarks Strip mode bypasses chat initialization and its OPENAI_API_KEY requirement. Otherwise,
 * chat initialization occurs even when no visitors are selected. Visitors share one header strategy
 * instance. Rollup requires both rollup enabled and at least one diagram type. Modification-time
 * lookup returns null on any filesystem error.
 * @requires fs/promises - Provides asynchronous UTF-8 file access and modification-time lookup.
 * @requires @jonverrier/prompt-repository - Supplies the in-memory prompt repository and OpenAI
 * chat driver.
 * @requires ./ModuleHeaderVisitor - Generates module headers when header generation is enabled.
 * @requires ./C4DiagramVisitor - Generates requested C4 diagrams.
 * @requires ./RollupC4Visitor - Generates rollup diagrams using the requested diagram types and
 * file specifications.
 * @requires ./StripHeaderVisitor - Removes headers in strip mode.
 * @requires ./HeaderStrategyFactory - Creates the shared strategy for the selected header style.
 * @requires ./Prompts.json - Supplies prompt definitions for the prompt repository.
 * @provides NodeFileReader - Reads UTF-8 files and retrieves modification times.
 * @provides NodeFileWriter - Writes UTF-8 file content.
 * @provides VisitorFactory - Selects and wires visitors according to documentation-generation
 * options.
 * @autodoc 2026-11-28 src=13584aa0
 */
// Copyright (c) 2025, 2026 Jon Verrier

import * as fs from 'fs/promises';
import {
   IPrompt,
   EModel,
   EModelProvider,
   PromptInMemoryRepository,
   ChatDriverFactory
} from '@jonverrier/prompt-repository';

import { IDocGenOptions, IDirectoryVisitor, IFileReader, IFileWriter } from './DocGenTypes';
import { ModuleHeaderVisitor } from './ModuleHeaderVisitor';
import { C4DiagramVisitor } from './C4DiagramVisitor';
import { RollupC4Visitor } from './RollupC4Visitor';
import { StripHeaderVisitor } from './StripHeaderVisitor';
import { HeaderStrategyFactory } from './HeaderStrategyFactory';
import typedPrompts from './Prompts.json';

/**
 * Production implementation of IFileReader using Node.js fs/promises.
 */
export class NodeFileReader implements IFileReader {
   async readFile(filePath: string): Promise<string> {
      return fs.readFile(filePath, 'utf8');
   }

   async getFileModifiedTime(filePath: string): Promise<Date | null> {
      try {
         const stat = await fs.stat(filePath);
         return stat.mtime;
      } catch {
         return null;
      }
   }
}

/**
 * Production implementation of IFileWriter using Node.js fs/promises.
 */
export class NodeFileWriter implements IFileWriter {
   async writeFile(filePath: string, content: string): Promise<void> {
      await fs.writeFile(filePath, content, 'utf8');
   }
}

/**
 * Factory that creates and wires all visitors for a doc-gen job.
 * In strip mode, returns only StripHeaderVisitor and creates no chat driver.
 * Otherwise includes ModuleHeaderVisitor unless options.skipHeaders is set.
 * Includes C4DiagramVisitor when options.c4DiagramTypes is non-empty.
 */
export class VisitorFactory {
   /**
    * Creates the full set of visitors for the given options.
    * All dependencies (chat driver, prompt repo, file I/O) are wired to
    * their production implementations.
    *
    * @param options - The parsed doc-gen options
    * @returns Array of visitors ready to be passed to DirectoryTreeTraverser
    */
   static createAll(options: IDocGenOptions): IDirectoryVisitor[] {
      const fileReader = new NodeFileReader();
      const fileWriter = new NodeFileWriter();

      // Strip mode needs no LLM: return before constructing the chat driver,
      // which requires OPENAI_API_KEY.
      if (options.stripHeaders) {
         return [new StripHeaderVisitor(fileReader, fileWriter)];
      }

      const promptRepo = new PromptInMemoryRepository(typedPrompts as IPrompt[]);
      const chatDriver = new ChatDriverFactory().create(EModel.kLarge, EModelProvider.kOpenAI);
      // One strategy instance is shared so every visitor reads and writes the same header style.
      const headerStrategy = HeaderStrategyFactory.create(options.headerStyle);

      const visitors: IDirectoryVisitor[] = [];

      if (!options.skipHeaders) {
         visitors.push(new ModuleHeaderVisitor(fileReader, fileWriter, chatDriver, promptRepo, headerStrategy));
      }

      if (options.c4DiagramTypes.length > 0) {
         visitors.push(
            new C4DiagramVisitor(
               fileReader,
               fileWriter,
               chatDriver,
               promptRepo,
               options.c4DiagramTypes,
               headerStrategy
            )
         );
      }

      if (options.rollup && options.c4DiagramTypes.length > 0) {
         visitors.push(
            new RollupC4Visitor(
               fileReader,
               fileWriter,
               chatDriver,
               promptRepo,
               options.c4DiagramTypes,
               options.fileSpecs,
               headerStrategy
            )
         );
      }

      return visitors;
   }
}
