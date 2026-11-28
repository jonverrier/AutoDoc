/**
 * @module ModuleHeaderExtract
 * Single source of truth for StrongAI module header sentinel markers and extraction helpers.
 *
 * @remarks Block extraction returns the original source if either boundary is missing. Date
 * extraction prefers line-start matches over embedded matches. Removal is atomic when any opening
 * marker is unclosed, preserves text preceding inline markers, and trims insertion-related blank
 * lines. Building always uses LF line endings.
 * @requires ./C4ReadmeUtils - Formats and parses the dates embedded in opening markers.
 * @provides SENTINEL_OPEN_PREFIX, SENTINEL_OPEN_SUFFIX, SENTINEL_CLOSE - Define the marker text
 * used to delimit generated headers.
 * @provides SENTINEL_OPEN_LINE_START_RE, SENTINEL_OPEN_FLEXIBLE_RE, SENTINEL_OPEN_ANYWHERE_RE -
 * Match opening markers for date capture and block boundary searches.
 * @provides extractModuleHeaderBlock - Selects the first complete generated header block.
 * @provides extractModuleHeaderDate - Reads the date embedded in an opening marker.
 * @provides stripModuleHeaderBlocks - Returns source with generated headers removed.
 * @provides removeModuleHeaderBlocks - Removes generated headers and reports removal count and
 * incomplete markers.
 * @provides IHeaderRemovalResult - Describes the resulting source and removal status.
 * @provides buildModuleHeaderBlock - Creates a dated, delimited header from generated text.
 * @autodoc 2026-11-28 src=db3d4181
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { formatDateYYYYMMDD, parseDateYYYYMMDD } from './C4ReadmeUtils';

/** Opening sentinel prefix (date appended before suffix). */
export const SENTINEL_OPEN_PREFIX = '// ===Start StrongAI Generated Comment (';

/** Opening sentinel suffix (follows YYYYMMDD date). */
export const SENTINEL_OPEN_SUFFIX = ')===';

/** Closing sentinel line for a generated header block. */
export const SENTINEL_CLOSE = '// ===End StrongAI Generated Comment===';

/** Line-start opening sentinel with captured YYYYMMDD date. */
export const SENTINEL_OPEN_LINE_START_RE = /^\/\/ ===Start StrongAI Generated Comment \((\d{8})\)===/m;

/** Opening sentinel anywhere in source with captured date (handles merged JSDoc cases). */
export const SENTINEL_OPEN_FLEXIBLE_RE = /\/\/ ===Start StrongAI Generated Comment \((\d{8})\)===/;

/** Opening sentinel anywhere in source without capture (block boundary search). */
export const SENTINEL_OPEN_ANYWHERE_RE = /\/\/ ===Start StrongAI Generated Comment \(\d{8}\)===/;

/**
 * Extracts the StrongAI generated header block from a source file.
 * Falls back to the full source when no sentinel block is present.
 * @param source - Full TypeScript source text
 * @returns Header block or full source
 */
export function extractModuleHeaderBlock(source: string): string {
   const openMatch = SENTINEL_OPEN_ANYWHERE_RE.exec(source);
   if (!openMatch) return source;

   const openIndex  = source.indexOf(openMatch[0]);
   const closeIndex = source.indexOf(SENTINEL_CLOSE, openIndex);
   if (closeIndex === -1) return source;

   return source.substring(openIndex, closeIndex + SENTINEL_CLOSE.length);
}

/**
 * Parses the embedded YYYYMMDD date from a module header sentinel, if present.
 * Checks line-start first, then flexible match for merged sentinels.
 * @param source - Full TypeScript source text
 * @returns Parsed header date or null
 */
export function extractModuleHeaderDate(source: string): Date | null {
   let match = SENTINEL_OPEN_LINE_START_RE.exec(source);
   if (!match) {
      match = SENTINEL_OPEN_FLEXIBLE_RE.exec(source);
   }
   if (!match) return null;
   return parseDateYYYYMMDD(match[1]);
}

/**
 * Removes all StrongAI generated header blocks from source.
 * A JSDoc close marker sharing a line with the opening sentinel is kept, so the JSDoc stays closed.
 * Blank lines added by insertion are removed, so strip-then-insert does not accumulate blank lines.
 * When an opening sentinel is unclosed, the source is returned unchanged.
 * @param source - Full TypeScript source text
 * @returns Source with generated header blocks removed
 */
export function stripModuleHeaderBlocks(source: string): string {
   return removeModuleHeaderBlocks(source).source;
}

/**
 * Result of removing StrongAI header blocks for strip mode.
 * @property source - Updated source, or the original source when `unclosed` is true
 * @property removedCount - Number of sentinel blocks removed
 * @property unclosed - True when an opening sentinel had no matching close; source is then left unchanged
 */
export interface IHeaderRemovalResult {
   source: string;
   removedCount: number;
   unclosed: boolean;
}

// One trailing blank line at the end of the text before a removed block (the visitor's separator).
const TRAILING_BLANK_LINE_RE = /(\r?\n)[ \t]*\r?\n$/;

// One leading blank line at the start of the text after a removed block (the builder's trailing blank line).
const LEADING_BLANK_LINE_RE = /^[ \t]*\r?\n/;

/**
 * Removes all StrongAI generated header blocks and undoes the blank lines that insertion added,
 * so that removing a freshly inserted header restores the original file text.
 * A JSDoc close marker sharing a line with the opening sentinel is kept, so hand-written
 * comments are never altered. If any opening sentinel is unclosed, nothing is removed.
 * @param source - Full TypeScript source text
 * @returns Updated source with removal count and unclosed flag
 */
export function removeModuleHeaderBlocks(source: string): IHeaderRemovalResult {
   const eol = source.includes('\r\n') ? '\r\n' : '\n';
   const re = new RegExp(SENTINEL_OPEN_FLEXIBLE_RE.source, 'g');
   let result = source;
   let removedCount = 0;
   let openMatch: RegExpExecArray | null;

   while ((openMatch = re.exec(result)) !== null) {
      const sentinelStart = openMatch.index;
      const closeIndex = result.indexOf(SENTINEL_CLOSE, sentinelStart);
      if (closeIndex === -1) {
         return { source, removedCount: 0, unclosed: true };
      }

      const afterClose = result.indexOf('\n', closeIndex + SENTINEL_CLOSE.length);
      const endIndex = afterClose === -1 ? result.length : afterClose + 1;

      const lineStart = result.lastIndexOf('\n', sentinelStart - 1) + 1;
      const prefix = result.substring(lineStart, sentinelStart);

      let before: string;
      if (prefix.trim() === '') {
         // Sentinel starts its own line: drop the whole line, and the separator blank line above it.
         before = result.substring(0, lineStart).replace(TRAILING_BLANK_LINE_RE, '$1');
      } else {
         // Sentinel shares a line with other text (e.g. a JSDoc close): keep that text.
         before = result.substring(0, sentinelStart).replace(/[ \t]+$/, '') + eol;
      }
      const after = result.substring(endIndex).replace(LEADING_BLANK_LINE_RE, '');

      result = before + after;
      removedCount++;
      re.lastIndex = 0;
   }

   return { source: result, removedCount, unclosed: false };
}

/**
 * Wraps LLM-generated plain text in StrongAI sentinel markers with `//` line prefixes.
 * @param generatedComment - Plain-text comment from the LLM
 * @param jobStartedAt - Job timestamp embedded in the opening sentinel
 * @returns Sentinel block including trailing blank line
 */
export function buildModuleHeaderBlock(generatedComment: string, jobStartedAt: Date): string {
   const dateStr   = formatDateYYYYMMDD(jobStartedAt);
   const openLine  = `${SENTINEL_OPEN_PREFIX}${dateStr}${SENTINEL_OPEN_SUFFIX}`;
   const commentLines = generatedComment
      .split('\n')
      .map(line => `// ${line}`)
      .join('\n');

   return `${openLine}\n${commentLines}\n${SENTINEL_CLOSE}\n\n`;
}
