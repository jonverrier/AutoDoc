/**
 * @module SentinelHeaderStrategy
 * Module header strategy for the original StrongAI sentinel style: LLM text in `//` lines
 * between `// ===Start StrongAI Generated Comment (YYYYMMDD)===` and `// ===End …===`,
 * inserted after any shebang, `@module` JSDoc block and copyright line.
 *
 * @remarks Insertion searches only the first 25 lines for module and copyright comments. Applying a
 * header removes existing generated blocks before inserting the replacement. Empty or non-string
 * model output returns a warning without replacement source. A missing or unreadable header date is
 * treated as a missing header.
 * @requires ./DocGenTypes - Identifies the sentinel header style.
 * @requires ./C4ReadmeUtils - Checks header dates against configured freshness rules.
 * @requires ./ModuleHeaderExtract - Extracts header text and dates, removes existing blocks, and
 * builds dated replacements.
 * @requires ./ModuleHeaderStrategy - Supplies missing and expired header reason values.
 * @requires ./PromptIds - Selects the module header generation prompt.
 * @provides findSentinelInsertionPoint - Locates the insertion offset for a generated sentinel
 * header.
 * @provides SentinelHeaderStrategy - Implements header extraction, freshness checks, prompt
 * parameters, and replacement for sentinel-style generation.
 * @autodoc 2026-11-28 src=bb268858
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { EHeaderStyle, IDocGenOptions } from './DocGenTypes';
import { isArtifactDateStale } from './C4ReadmeUtils';
import {
   buildModuleHeaderBlock,
   extractModuleHeaderBlock,
   extractModuleHeaderDate,
   stripModuleHeaderBlocks
} from './ModuleHeaderExtract';
import { EHeaderStaleReason, IHeaderApplyResult, IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { moduleHeaderCommentPromptId } from './PromptIds';

// Regex to find the first JSDoc block containing @module (from /** to */).
const MODULE_BLOCK_RE = /\/\*\*[\s\S]*?@module[\s\S]*?\*\//;

// Regex for copyright: block comment (/* ... Copyright ... */) or single-line (// ... Copyright ...).
const COPYRIGHT_BLOCK_RE = /\/\*(?:(?!\*\/)[\s\S])*?Copyright[\s\S]*?\*\//i;
const COPYRIGHT_LINE_RE  = /\/\/[^\n]*Copyright[^\n]*/im;

// Target word count for the generated sentinel comment.
const SENTINEL_WORD_COUNT = 150;

// Only search for delimiters in the preamble (avoids matching copyright/@module in later JSDoc).
const PREAMBLE_LINE_LIMIT = 25;

/**
 * Returns the index immediately after the given match (including its trailing newline).
 */
function indexAfterLine(match: string, inText: string): number {
   const endIndex = inText.indexOf(match) + match.length;
   const afterNewline = inText.indexOf('\n', endIndex);
   return afterNewline === -1 ? endIndex : afterNewline + 1;
}

/**
 * Returns the index at which to insert the generated header block.
 * Inserts after the later of: shebang, @module block, copyright.
 * Only searches the preamble (first PREAMBLE_LINE_LIMIT lines) to avoid matching
 * copyright or @module text inside later JSDoc blocks.
 * @param source - File content (with generated header already stripped)
 * @returns Insertion index
 */
export function findSentinelInsertionPoint(source: string): number {
   const lines = source.split('\n');
   const preamble = lines.slice(0, PREAMBLE_LINE_LIMIT).join('\n');

   let best = 0;

   // 1. Shebang
   if (source.startsWith('#!')) {
      const nl = source.indexOf('\n');
      best = Math.max(best, nl === -1 ? source.length : nl + 1);
   }

   // 2. @module block
   const moduleMatch = preamble.match(MODULE_BLOCK_RE);
   if (moduleMatch) {
      best = Math.max(best, indexAfterLine(moduleMatch[0], source));
   }

   // 3. Copyright (block or line)
   const blockMatch = preamble.match(COPYRIGHT_BLOCK_RE);
   if (blockMatch) {
      best = Math.max(best, indexAfterLine(blockMatch[0], source));
   }
   const lineMatch = preamble.match(COPYRIGHT_LINE_RE);
   if (lineMatch) {
      best = Math.max(best, indexAfterLine(lineMatch[0], source));
   }

   return best;
}

/**
 * Sentinel-style module headers (the default and original AutoDoc behaviour).
 */
export class SentinelHeaderStrategy implements IModuleHeaderStrategy {
   readonly style = EHeaderStyle.kSentinel;
   readonly promptId = moduleHeaderCommentPromptId;
   readonly outputSchema = null;
   readonly targetWordCount = SENTINEL_WORD_COUNT;

   extractHeader(source: string): string {
      return extractModuleHeaderBlock(source);
   }

   extractHeaderDate(source: string): Date | null {
      return extractModuleHeaderDate(source);
   }

   staleReason(source: string, options: IDocGenOptions): EHeaderStaleReason | null {
      const headerDate = extractModuleHeaderDate(source);
      if (headerDate === null) {
         return EHeaderStaleReason.kMissing;
      }
      return isArtifactDateStale(headerDate, options) ? EHeaderStaleReason.kExpired : null;
   }

   buildPromptParameters(source: string, wordCount: number): Record<string, string> {
      return {
         moduleSource: source,
         wordCount: String(wordCount)
      };
   }

   applyHeader(source: string, llmOutput: unknown, jobStartedAt: Date, _filePath: string): IHeaderApplyResult {
      if (typeof llmOutput !== 'string' || llmOutput.trim().length === 0) {
         return { source: null, warnings: ['LLM returned no header text'], notes: [] };
      }
      const stripped = stripModuleHeaderBlocks(source);
      const newHeader = buildModuleHeaderBlock(llmOutput, jobStartedAt);
      const insertPoint = findSentinelInsertionPoint(stripped);
      // Add blank line before block when inserting after prior content, to visually separate comments
      const separator = insertPoint > 0 ? '\n' : '';
      return {
         source: stripped.substring(0, insertPoint) + separator + newHeader + stripped.substring(insertPoint),
         warnings: [],
         notes: []
      };
   }
}
