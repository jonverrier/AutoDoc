/**
 * @module ModuleHeaderStrategy
 * Contract for a module header style: how a header is found in a source file, how its
 * freshness is judged, what the LLM is asked for, and how the LLM output is written back.
 * Visitors depend only on this interface, so header styles can be swapped without
 * changing the pipeline.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { IDocGenOptions } from './DocGenTypes';

/**
 * Supported module header styles.
 * kSentinel: LLM text in `//` lines between StrongAI sentinel markers.
 */
export enum EHeaderStyle {
   kSentinel = 'kSentinel'
}

/**
 * Why a module header needs regenerating.
 * kMissing: no generated header is present.
 * kExpired: the header is older than the configured time window.
 */
export enum EHeaderStaleReason {
   kMissing = 'kMissing',
   kExpired = 'kExpired'
}

/**
 * A module header style. Implementations are pure text transforms with no I/O or LLM calls.
 */
export interface IModuleHeaderStrategy {
   /** The style this strategy implements. */
   readonly style: EHeaderStyle;

   /** Prompt used to generate the header text. */
   readonly promptId: string;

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
    * @param source - Full TypeScript source text
    * @param llmOutput - Raw LLM response
    * @param jobStartedAt - Job timestamp recorded in the new header
    */
   applyHeader(source: string, llmOutput: string, jobStartedAt: Date): string;
}
