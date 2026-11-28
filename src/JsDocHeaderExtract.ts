/**
 * @module JsDocHeaderExtract
 * Parsing, hashing and assembly for JSDoc-style module headers. Finds the leading
 * `/** @module … *\/` block, works out which parts are human-owned and which belong to
 * the tool, and rebuilds the block from generated content while copying human lines
 * through unchanged. Pure text functions: no I/O and no LLM calls.
 *
 * Parsing uses comment-parser; prose wrapping uses word-wrap.
 *
 * @remarks Only comments starting within the first 25 lines qualify. Description ownership depends
 * on a whitespace-normalised hash; unstamped remarks become human-owned description text. Assembly
 * reparses its output and rejects changes to protected content. Source hashes ignore module
 * headers, legacy headers, trailing whitespace and empty lines. Replacement inserts after a shebang
 * when no header exists.
 * @requires crypto - Computes truncated SHA-256 hashes for source and description stamps.
 * @requires comment-parser - Parses comment tags while retaining source lines for preservation
 * checks and rebuilding.
 * @requires word-wrap - Wraps generated prose and tag text.
 * @requires @jonverrier/prompt-repository - Supplies InvalidOperationError for assembly and
 * preservation failures.
 * @requires ./ModuleHeaderExtract - Removes legacy module headers before source hashing.
 * @provides MODULE_TAG, AUTODOC_TAG, TOOL_OWNED_TAGS - Define module identification, stamping and
 * tool-owned tags.
 * @provides STAMP_HASH_LENGTH, JSDOC_WRAP_COLUMN - Set stamp hash length and generated line
 * wrapping width.
 * @provides EDescriptionOwner - Distinguishes absent, tool-owned and human-owned descriptions.
 * @provides IAutodocStamp, IHumanTag, IModuleJsDoc - Describe parsed header metadata, retained tags
 * and ownership.
 * @provides IRequiresEntry, IProvidesEntry, IGeneratedModuleDoc - Define generated documentation
 * content and dependency and export entries.
 * @provides IBuiltModuleJsDoc - Contains assembled header text and the remarks-folding indicator.
 * @provides computeSourceHash, computeDescriptionHash - Produce normalised hashes for change
 * detection and description ownership.
 * @provides formatIsoDate, parseAutodocStamp, formatAutodocStamp - Format local dates and convert
 * stamp text to and from structured metadata.
 * @provides findModuleJsDoc - Locates and parses the eligible module header and determines content
 * ownership.
 * @provides buildModuleJsDoc - Assembles a stamped header while validating preservation of
 * human-owned content.
 * @provides replaceModuleJsDoc - Replaces an existing module header or inserts a new one.
 * @provides detectEol - Selects CRLF when present in source, otherwise LF.
 * @autodoc 2026-11-28 src=055830aa
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { createHash } from 'crypto';
import { Block, Line, parse as parseComments, tokenizers } from 'comment-parser';
import wordWrap from 'word-wrap';
import { InvalidOperationError } from '@jonverrier/prompt-repository';

import { removeModuleHeaderBlocks } from './ModuleHeaderExtract';

/** Tag that names the module. A block must contain it to be the module header. */
export const MODULE_TAG = 'module';

/** Tag carrying the tool's stamp: date, source hash and (when tool-owned) description hash. */
export const AUTODOC_TAG = 'autodoc';

/** Tags the tool owns and rebuilds on every refresh, in output order. */
export const TOOL_OWNED_TAGS: readonly string[] = ['remarks', 'requires', 'provides', AUTODOC_TAG];

/** Hex characters kept from each SHA-256 hash in the stamp. */
export const STAMP_HASH_LENGTH = 8;

/** Maximum line length of generated lines, including the ` * ` prefix. */
export const JSDOC_WRAP_COLUMN = 100;

/** Only blocks starting within this many lines of the top of the file are module headers. */
const PREAMBLE_LINE_LIMIT = 25;

const LINE_PREFIX  = ' * ';
const BLANK_LINE   = ' *';
const BLOCK_OPEN   = '/**';
const BLOCK_CLOSE  = ' */';
const REMARKS_TAG  = 'remarks';
const REQUIRES_TAG = 'requires';
const PROVIDES_TAG = 'provides';

const STAMP_RE = new RegExp(
   `^(\\d{4})-(\\d{2})-(\\d{2})\\s+src=([0-9a-f]{${STAMP_HASH_LENGTH}})` +
   `(?:\\s+desc=([0-9a-f]{${STAMP_HASH_LENGTH}}))?\\s*$`
);

// Read every tag as tag + free text, so no word after a tag is mistaken for a name or type.
const PARSE_OPTIONS = {
   spacing: 'preserve' as const,
   tokenizers: [tokenizers.tag(), tokenizers.description('preserve')]
};

/**
 * Who owns the module description.
 * kNone: there is no description; the tool writes one.
 * kTool: the description matches the tool's stamp hash; the tool may rewrite it.
 * kHuman: someone wrote or edited it; it is never changed.
 */
export enum EDescriptionOwner {
   kNone  = 'kNone',
   kTool  = 'kTool',
   kHuman = 'kHuman'
}

/** Parsed `@autodoc` stamp. */
export interface IAutodocStamp {
   date: Date;
   sourceHash: string;
   descriptionHash: string | null;
}

/** A human-owned tag other than `@module`, as tag name and normalised text. */
export interface IHumanTag {
   tag: string;
   text: string;
}

/** The module JSDoc block found in a source file. */
export interface IModuleJsDoc {
   /** Index of `/**` in the source. */
   startIndex: number;
   /** Index just after the closing `*\/`. */
   endIndex: number;
   /** Name given by `@module`. */
   moduleName: string;
   /** Description text (before the first tag and after `@module <name>`), lines joined with `\n`. */
   description: string;
   descriptionOwner: EDescriptionOwner;
   /** Human-owned tags other than `@module`, in source order. */
   humanTags: IHumanTag[];
   /** Parsed stamp, or null when absent or malformed. */
   stamp: IAutodocStamp | null;
   /** True when the block has no stamp yet but has a hand-written `@remarks` (folded into the description on rebuild). */
   hasHumanRemarks: boolean;
   /** Parsed comment-parser block. */
   block: Block;
}

/** One module the file depends on, and why. */
export interface IRequiresEntry {
   module: string;
   why: string;
}

/** One symbol the file provides, and what it is. */
export interface IProvidesEntry {
   symbol: string;
   what: string;
}

/** Tool-generated content for a module header. */
export interface IGeneratedModuleDoc {
   /** New description, used only when the description is not human-owned. */
   description: string | null;
   remarks: string;
   requires: IRequiresEntry[];
   provides: IProvidesEntry[];
}

/** Result of building a module JSDoc block. */
export interface IBuiltModuleJsDoc {
   /** Block text from `/**` to `*\/`, using the requested line ending. */
   text: string;
   /** True when a hand-written `@remarks` was moved into the description. */
   foldedRemarks: boolean;
}

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

function shortHash(text: string): string {
   return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, STAMP_HASH_LENGTH);
}

/** Collapses all whitespace to single spaces and trims. */
function normaliseText(text: string): string {
   return text.replace(/\s+/g, ' ').trim();
}

/**
 * Hash of the source with the module JSDoc block and any legacy sentinel blocks removed.
 * Line endings, trailing whitespace and blank lines are ignored, so writing the header,
 * a git checkout, or reflowing blank lines does not change it.
 * @param source - Full TypeScript source text
 * @returns Short hex hash
 */
export function computeSourceHash(source: string): string {
   let body = removeModuleHeaderBlocks(source).source;
   const doc = findModuleJsDoc(body);
   if (doc) {
      body = body.substring(0, doc.startIndex) + body.substring(doc.endIndex);
   }
   const lines = body
      .split(/\r?\n/)
      .map(line => line.trimEnd())
      .filter(line => line.length > 0);
   return shortHash(lines.join('\n'));
}

/**
 * Hash of a description after whitespace normalisation.
 * @param description - Description text
 * @returns Short hex hash
 */
export function computeDescriptionHash(description: string): string {
   return shortHash(normaliseText(description));
}

// ---------------------------------------------------------------------------
// Dates and stamps
// ---------------------------------------------------------------------------

/** Formats a date as local YYYY-MM-DD. */
export function formatIsoDate(date: Date): string {
   const y = date.getFullYear();
   const m = String(date.getMonth() + 1).padStart(2, '0');
   const d = String(date.getDate()).padStart(2, '0');
   return `${y}-${m}-${d}`;
}

/**
 * Parses the text of an `@autodoc` tag.
 * @param text - Tag text, e.g. "2026-11-28 src=1a2b3c4d desc=9f8e7d6c"
 * @returns Parsed stamp, or null when malformed
 */
export function parseAutodocStamp(text: string): IAutodocStamp | null {
   const match = STAMP_RE.exec(normaliseText(text));
   if (!match) return null;
   const [, y, m, d, sourceHash, descriptionHash] = match;
   const date = new Date(Number(y), Number(m) - 1, Number(d));
   if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) {
      return null;
   }
   return { date, sourceHash, descriptionHash: descriptionHash ?? null };
}

/**
 * Formats the text of an `@autodoc` tag.
 * @param stamp - Stamp to format
 * @returns Tag text (without the tag itself)
 */
export function formatAutodocStamp(stamp: IAutodocStamp): string {
   const desc = stamp.descriptionHash ? ` desc=${stamp.descriptionHash}` : '';
   return `${formatIsoDate(stamp.date)} src=${stamp.sourceHash}${desc}`;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Line classification inside a module block. */
type LineRole =
   | { kind: 'opener' }
   | { kind: 'closer' }
   | { kind: 'description' }
   | { kind: 'moduleTag' }
   | { kind: 'moduleText' }
   | { kind: 'humanTag' }
   | { kind: 'toolTag'; tag: string };

function hasContent(line: Line): boolean {
   return line.tokens.tag.length > 0 || line.tokens.description.trim().length > 0;
}

function isOpenerOnly(line: Line): boolean {
   return line.tokens.delimiter === BLOCK_OPEN && !hasContent(line) && line.tokens.end === '';
}

function isCloserOnly(line: Line): boolean {
   return line.tokens.end !== '' && !hasContent(line) && line.tokens.delimiter !== BLOCK_OPEN;
}

/** Classifies every line of a block by the part of the header it belongs to. */
function classifyLines(block: Block): Map<Line, LineRole> {
   const roles = new Map<Line, LineRole>();
   for (const line of block.source) {
      if (isOpenerOnly(line)) roles.set(line, { kind: 'opener' });
      else if (isCloserOnly(line)) roles.set(line, { kind: 'closer' });
      else roles.set(line, { kind: 'description' });
   }
   for (const spec of block.tags) {
      spec.source.forEach((line, index) => {
         const existing = roles.get(line);
         if (existing && (existing.kind === 'opener' || existing.kind === 'closer')) return;
         if (spec.tag === MODULE_TAG) {
            roles.set(line, { kind: index === 0 ? 'moduleTag' : 'moduleText' });
         } else if (TOOL_OWNED_TAGS.includes(spec.tag)) {
            roles.set(line, { kind: 'toolTag', tag: spec.tag });
         } else {
            roles.set(line, { kind: 'humanTag' });
         }
      });
   }
   return roles;
}

/** Description text of a block: text before the first tag plus text after `@module <name>`. */
function readDescription(block: Block): { moduleName: string; description: string } {
   const moduleSpec = block.tags.find(spec => spec.tag === MODULE_TAG);
   const moduleText = moduleSpec ? moduleSpec.description : '';
   const firstLineEnd = moduleText.indexOf('\n');
   const firstLine = firstLineEnd === -1 ? moduleText : moduleText.substring(0, firstLineEnd);
   const [moduleName, ...sameLineWords] = firstLine.trim().split(/\s+/);
   const continuation = firstLineEnd === -1 ? '' : moduleText.substring(firstLineEnd + 1);

   const parts = [block.description, sameLineWords.join(' '), continuation]
      .map(part => part.trim())
      .filter(part => part.length > 0);
   return { moduleName: moduleName ?? '', description: parts.join('\n') };
}

/** Byte offset of the start of each line in source. */
function lineOffsets(source: string): number[] {
   const offsets = [0];
   for (let i = 0; i < source.length; i++) {
      if (source[i] === '\n') offsets.push(i + 1);
   }
   return offsets;
}

/**
 * Finds the module JSDoc block: the first `/** … *\/` comment starting in the preamble
 * that contains an `@module` tag.
 * @param source - Full TypeScript source text
 * @returns Parsed module block, or null when there is none
 */
export function findModuleJsDoc(source: string): IModuleJsDoc | null {
   const blocks = parseComments(source, PARSE_OPTIONS);
   const block = blocks.find(candidate =>
      candidate.source[0].number < PREAMBLE_LINE_LIMIT &&
      candidate.tags.some(spec => spec.tag === MODULE_TAG));
   if (!block) return null;

   const offsets = lineOffsets(source);
   const firstLine = block.source[0];
   const lastLine = block.source[block.source.length - 1];
   const startIndex = offsets[firstLine.number] + firstLine.source.indexOf(BLOCK_OPEN);
   const endIndex = offsets[lastLine.number] + lastLine.source.lastIndexOf('*/') + 2;

   const { moduleName, description } = readDescription(block);
   const stampSpec = block.tags.find(spec => spec.tag === AUTODOC_TAG);
   const stamp = stampSpec ? parseAutodocStamp(stampSpec.description) : null;

   let descriptionOwner: EDescriptionOwner;
   if (description.length === 0) {
      descriptionOwner = EDescriptionOwner.kNone;
   } else if (stamp?.descriptionHash && stamp.descriptionHash === computeDescriptionHash(description)) {
      descriptionOwner = EDescriptionOwner.kTool;
   } else {
      descriptionOwner = EDescriptionOwner.kHuman;
   }

   const humanTags = block.tags
      .filter(spec => spec.tag !== MODULE_TAG && !TOOL_OWNED_TAGS.includes(spec.tag))
      .map(spec => ({ tag: spec.tag, text: normaliseText(spec.description) }));

   const hasHumanRemarks = stamp === null && block.tags.some(spec => spec.tag === REMARKS_TAG);

   return {
      startIndex,
      endIndex,
      moduleName,
      description,
      descriptionOwner,
      humanTags,
      stamp,
      hasHumanRemarks,
      block
   };
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** Escapes text so it cannot close the comment. */
function escapeCommentText(text: string): string {
   return text.replace(/\*\//g, '*\\/');
}

/**
 * Wraps one paragraph so that each line, with the ` * ` prefix, fits JSDOC_WRAP_COLUMN.
 * A wrapped line that would start with `@` is joined to the line before it, so it is never read as a tag.
 */
function wrapParagraph(text: string, firstLinePrefix = ''): string[] {
   const width = JSDOC_WRAP_COLUMN - LINE_PREFIX.length;
   const wrapped = wordWrap(firstLinePrefix + escapeCommentText(normaliseText(text)), {
      width,
      indent: '',
      trim: true,
      newline: '\n'
   }).split('\n');
   const lines: string[] = [];
   for (const line of wrapped) {
      if (line.startsWith('@') && lines.length > 0) {
         lines[lines.length - 1] += ` ${line}`;
      } else {
         lines.push(line);
      }
   }
   // Text that itself starts with "@" (not a tag line we are building) is escaped.
   if (firstLinePrefix === '' && lines.length > 0 && lines[0].startsWith('@')) {
      lines[0] = `\\${lines[0]}`;
   }
   return lines;
}

/** Wraps multi-paragraph prose (paragraphs separated by blank lines). */
function wrapProse(text: string, firstLinePrefix = ''): string[] {
   const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length > 0);
   const lines: string[] = [];
   paragraphs.forEach((paragraph, index) => {
      if (index > 0) lines.push('');
      lines.push(...wrapParagraph(paragraph, index === 0 ? firstLinePrefix : ''));
   });
   if (lines.length === 0 && firstLinePrefix) lines.push(firstLinePrefix.trimEnd());
   return lines;
}

/** Turns content lines (without prefix) into block lines; empty strings become blank lines. */
function toBlockLines(content: string[]): string[] {
   return content.map(line => (line.length === 0 ? BLANK_LINE : `${LINE_PREFIX}${line}`));
}

/** Renders a kept human line: verbatim, unless it shares a line with `/**` or `*\/`. */
function renderHumanLine(line: Line): string {
   const { tokens } = line;
   const sharesMarker = tokens.delimiter === BLOCK_OPEN || tokens.end !== '';
   if (!sharesMarker) {
      return line.source.replace(/\r$/, '');
   }
   const text = `${tokens.tag}${tokens.tag ? tokens.postTag : ''}${tokens.description}`.trimEnd();
   return text.length === 0 ? BLANK_LINE : `${LINE_PREFIX}${text}`;
}

/** Renders a hand-written `@remarks` line with the tag removed, for folding into the description. */
function renderFoldedRemarksLine(line: Line): string {
   const { tokens } = line;
   if (tokens.tag === `@${REMARKS_TAG}`) {
      const text = tokens.description.trimEnd();
      return text.length === 0 ? BLANK_LINE : `${LINE_PREFIX}${text}`;
   }
   return renderHumanLine(line);
}

function isBlankRendered(line: string): boolean {
   return line.trim() === '*' || line.trim() === '';
}

function trimTrailingBlank(lines: string[]): string[] {
   const result = [...lines];
   while (result.length > 0 && isBlankRendered(result[result.length - 1])) result.pop();
   return result;
}

function trimLeadingBlank(lines: string[]): string[] {
   let start = 0;
   while (start < lines.length && isBlankRendered(lines[start])) start++;
   return lines.slice(start);
}

/** Builds the tool-owned tag lines. */
function buildToolLines(generated: IGeneratedModuleDoc, stamp: IAutodocStamp): string[] {
   const content: string[] = [];
   if (normaliseText(generated.remarks).length > 0) {
      content.push(...wrapProse(generated.remarks, `@${REMARKS_TAG} `));
   }
   for (const entry of generated.requires) {
      content.push(...wrapParagraph(`${normaliseText(entry.module)} - ${entry.why}`, `@${REQUIRES_TAG} `));
   }
   for (const entry of generated.provides) {
      content.push(...wrapParagraph(`${normaliseText(entry.symbol)} - ${entry.what}`, `@${PROVIDES_TAG} `));
   }
   content.push(`@${AUTODOC_TAG} ${formatAutodocStamp(stamp)}`);
   return toBlockLines(content);
}

/** Human-owned content of a block, for the post-assembly guard. */
function humanSignature(doc: IModuleJsDoc, includeDescription: boolean): string {
   return JSON.stringify({
      moduleName: doc.moduleName,
      description: includeDescription ? normaliseText(doc.description) : null,
      humanTags: doc.humanTags
   });
}

/**
 * Builds a module JSDoc block from generated content, keeping every human-owned part.
 * When `existing` is null, a new block is created for `moduleName`.
 * Throws InvalidOperationError if the rebuilt block would lose or change human-owned content.
 * @param existing - Current module block, or null
 * @param moduleName - Module name used when creating a new block
 * @param generated - Tool-generated content
 * @param stampDate - Date recorded in the stamp
 * @param sourceHash - Hash from computeSourceHash() for the file being documented
 * @param eol - Line ending to use ("\n" or "\r\n")
 * @returns Block text and whether hand-written remarks were folded into the description
 */
export function buildModuleJsDoc(
   existing: IModuleJsDoc | null,
   moduleName: string,
   generated: IGeneratedModuleDoc,
   stampDate: Date,
   sourceHash: string,
   eol: string
): IBuiltModuleJsDoc {
   const owner = existing ? existing.descriptionOwner : EDescriptionOwner.kNone;
   const foldedRemarks = existing !== null && existing.hasHumanRemarks;
   // Folded hand-written remarks make the description human-owned.
   const humanDescription = owner === EDescriptionOwner.kHuman || foldedRemarks;
   const newDescription = !humanDescription && generated.description && normaliseText(generated.description).length > 0
      ? generated.description
      : null;
   // A tool-owned description is kept when no replacement was generated.
   const keepDescription = humanDescription || (owner === EDescriptionOwner.kTool && newDescription === null);

   // Split the existing block's lines into the head (up to the end of the @module text),
   // folded remarks, and the remaining human tags.
   let head: string[] = [];
   const folded: string[] = [];
   const rest: string[] = [];

   if (existing) {
      const roles = classifyLines(existing.block);
      let seenModule = false;
      for (const line of existing.block.source) {
         const role = roles.get(line)!;
         switch (role.kind) {
            case 'opener':
            case 'closer':
               break;
            case 'description':
            case 'moduleText':
               if (keepDescription) {
                  (seenModule && role.kind === 'description' ? rest : head).push(renderHumanLine(line));
               }
               break;
            case 'moduleTag': {
               seenModule = true;
               const sameLineText = line.tokens.description.trim().split(/\s+/).slice(1).join(' ');
               head.push(!keepDescription && sameLineText.length > 0
                  ? `${LINE_PREFIX}@${MODULE_TAG} ${existing.moduleName}`
                  : renderHumanLine(line));
               break;
            }
            case 'humanTag':
               (seenModule ? rest : head).push(renderHumanLine(line));
               break;
            case 'toolTag':
               if (foldedRemarks && role.tag === REMARKS_TAG) {
                  folded.push(renderFoldedRemarksLine(line));
               }
               break;
            default: {
               const unhandled: never = role;
               throw new InvalidOperationError(`Unhandled line role: ${JSON.stringify(unhandled)}`);
            }
         }
      }
   } else {
      head = [`${LINE_PREFIX}@${MODULE_TAG} ${moduleName}`];
   }

   let body = trimTrailingBlank(head);
   if (newDescription) {
      body.push(...toBlockLines(wrapProse(newDescription)));
   }
   const foldedLines = trimTrailingBlank(trimLeadingBlank(folded));
   if (foldedLines.length > 0) {
      body.push(BLANK_LINE, ...foldedLines);
   }
   const restLines = trimTrailingBlank(trimLeadingBlank(rest));
   if (restLines.length > 0) {
      body = trimTrailingBlank(body);
      body.push(BLANK_LINE, ...restLines);
   }
   body = trimTrailingBlank(body);

   const description = keepDescription
      ? existing!.description
      : newDescription ?? '';
   const descriptionHash = !humanDescription && normaliseText(description).length > 0
      ? computeDescriptionHash(description)
      : null;
   const stamp: IAutodocStamp = { date: stampDate, sourceHash, descriptionHash };
   body.push(BLANK_LINE, ...buildToolLines(generated, stamp));

   const text = [BLOCK_OPEN, ...body, BLOCK_CLOSE].join(eol);

   // Guard: re-read the block and check that human-owned content survived unchanged.
   const rebuilt = findModuleJsDoc(text);
   if (!rebuilt) {
      throw new InvalidOperationError('Rebuilt module JSDoc block could not be parsed');
   }
   if (existing) {
      const expectedDescription = foldedRemarks
         ? `${existing.description}\n${foldedRemarksText(existing)}`
         : existing.description;
      const expected = humanSignature({ ...existing, description: expectedDescription }, keepDescription);
      const actual = humanSignature(rebuilt, keepDescription);
      if (expected !== actual) {
         throw new InvalidOperationError('Rebuilt module JSDoc block does not preserve human-owned content');
      }
   }
   if (rebuilt.stamp === null) {
      throw new InvalidOperationError('Rebuilt module JSDoc block has no valid @autodoc stamp');
   }

   return { text, foldedRemarks };
}

/** Text of a hand-written `@remarks` tag. */
function foldedRemarksText(doc: IModuleJsDoc): string {
   return doc.block.tags
      .filter(spec => spec.tag === REMARKS_TAG)
      .map(spec => spec.description)
      .join('\n');
}

/**
 * Returns the source with its module JSDoc block replaced by `blockText`, or with
 * `blockText` inserted at the top (after any shebang) when the file has no module block.
 * @param source - Full TypeScript source text
 * @param blockText - New block text from buildModuleJsDoc()
 * @returns Updated source
 */
export function replaceModuleJsDoc(source: string, blockText: string): string {
   const doc = findModuleJsDoc(source);
   if (doc) {
      return source.substring(0, doc.startIndex) + blockText + source.substring(doc.endIndex);
   }
   const eol = detectEol(source);
   let insertAt = 0;
   if (source.startsWith('#!')) {
      const nl = source.indexOf('\n');
      insertAt = nl === -1 ? source.length : nl + 1;
   }
   const before = source.substring(0, insertAt);
   const after = source.substring(insertAt);
   return `${before}${blockText}${eol}${after}`;
}

/**
 * Returns the line ending used by the source: CRLF when present, otherwise LF.
 * @param source - Source text
 */
export function detectEol(source: string): string {
   return source.includes('\r\n') ? '\r\n' : '\n';
}
