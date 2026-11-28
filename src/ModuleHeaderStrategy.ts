/**
 * @module ModuleHeaderStrategy
 * Contract for a module header style: how a header is found in a source file, how its
 * freshness is judged, what the LLM is asked for, and how the LLM output is written back.
 * Visitors depend only on this interface, so header styles can be swapped without
 * changing the pipeline.
 *
 * @provides EHeaderStaleReason - Categorizes regeneration triggers for callers evaluating header
 * freshness.
 * @provides IHeaderApplyResult - Carries an optional source update alongside diagnostic and
 * informational messages.
 * @provides IModuleHeaderStrategy - Defines the shared contract implemented by interchangeable
 * header strategies.
 * @autodoc 2026-11-28 src=d4607778
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { EHeaderStyle, IDocGenOptions } from './DocGenTypes';

/**
 * Why a module header needs regenerating.
 * kMissing: no generated header is present.
 * kExpired: the header is older than the configured time window.
 * kChanged: the source has changed since the header was generated.
 */
export enum EHeaderStaleReason {
   kMissing = 'kMissing',
   kExpired = 'kExpired',
   kChanged = 'kChanged'
}

/**
 * Result of applying LLM output to a source file.
 * @property source - Updated source, or null when the output was unusable and the file must be left unchanged
 * @property warnings - Problems to report (always non-empty when source is null)
 * @property notes - Informational messages about the update, e.g. folded remarks
 */
export interface IHeaderApplyResult {
   source: string | null;
   warnings: string[];
   notes: string[];
}

/**
 * A module header style. Implementations are pure text transforms with no I/O or LLM calls.
 */
export interface IModuleHeaderStrategy {
   /** The style this strategy implements. */
   readonly style: EHeaderStyle;

   /** Prompt used to generate the header text. */
   readonly promptId: string;

   /** Target word count passed to the prompt for the generated text. */
   readonly targetWordCount: number;

   /**
    * JSON schema the LLM output must match, or null when the strategy takes plain text.
    * When set, the caller requests structured output and passes the parsed JSON (or null) to applyHeader().
    */
   readonly outputSchema: Record<string, unknown> | null;

   /**
    * Returns the header text used as input to C4 and rollup prompts.
    * Falls back to the full source when no header is present.
    * @param source - Full TypeScript source text
    */
   extractHeader(source: string): string;

   /**
    * Returns the date the header was last generated, or null when absent or malformed.
    * @param source - Full TypeScript source text
    */
   extractHeaderDate(source: string): Date | null;

   /**
    * Returns why the header needs regenerating, or null when it is fresh.
    * @param source - Full TypeScript source text
    * @param options - Job options (jobStartedAt, timeWindow)
    */
   staleReason(source: string, options: IDocGenOptions): EHeaderStaleReason | null;

   /**
    * Returns the user-prompt parameters for generating this file's header.
    * @param source - Full TypeScript source text
    * @param wordCount - Target word count for the generated text
    */
   buildPromptParameters(source: string, wordCount: number): Record<string, string>;

   /**
    * Returns the source with its generated header replaced by one built from the LLM output.
    * Unusable output is reported in the result (source null), not thrown.
    * @param source - Full TypeScript source text
    * @param llmOutput - Plain text when outputSchema is null; otherwise parsed JSON, or null when parsing failed
    * @param jobStartedAt - Job timestamp recorded in the new header
    * @param filePath - Path of the file, used to name a new module block
    */
   applyHeader(source: string, llmOutput: unknown, jobStartedAt: Date, filePath: string): IHeaderApplyResult;
}
