/**
 * @module JsDocHeaderStrategy
 * Module header strategy for JSDoc-style headers: one standard `/** @module … *\/` block per
 * file, enhanced with tool-owned `@remarks`, `@requires`, `@provides` and `@autodoc` tags while
 * human-written text is kept. The LLM returns structured JSON, validated with ajv against
 * the same schema the LLM is given.
 *
 * @remarks Freshness depends only on the source hash, not elapsed time. Leftover legacy headers
 * force migration; unclosed legacy headers prevent changes. Schema-valid dependency and export
 * entries containing only whitespace are discarded. Existing module names take precedence over
 * filenames, and source line endings are retained.
 * @requires path - Derives a fallback module name from the file path.
 * @requires ajv - Validates generated documentation against the output schema and reports
 * validation errors.
 * @requires ./DocGenTypes - Supplies the JSDoc header style identifier.
 * @requires ./JsDocHeaderExtract - Handles description ownership, source hashing, line endings, and
 * JSDoc header extraction, construction and replacement.
 * @requires ./ModuleHeaderExtract - Extracts and removes legacy sentinel headers for migration.
 * @requires ./ModuleHeaderStrategy - Supplies missing and changed header classifications.
 * @requires ./PromptIds - Identifies the prompt used to generate module documentation.
 * @provides MAX_REQUIRES_ENTRIES, MAX_PROVIDES_ENTRIES - Limit each generated dependency and export
 * list to 15 entries.
 * @provides JSDOC_OUTPUT_SCHEMA - Defines the structured documentation format for prompting and
 * response validation.
 * @provides JsDocHeaderStrategy - Implements JSDoc header extraction, freshness checks, prompt
 * preparation and validated header application.
 * @autodoc 2026-11-28 src=7fc0ee5c
 */
// Copyright (c) 2025, 2026 Jon Verrier

import * as path from 'path';
import Ajv from 'ajv';

import { EHeaderStyle, IDocGenOptions } from './DocGenTypes';
import {
   EDescriptionOwner,
   IGeneratedModuleDoc,
   buildModuleJsDoc,
   computeSourceHash,
   detectEol,
   findModuleJsDoc,
   replaceModuleJsDoc
} from './JsDocHeaderExtract';
import { extractModuleHeaderBlock, removeModuleHeaderBlocks } from './ModuleHeaderExtract';
import { EHeaderStaleReason, IHeaderApplyResult, IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { moduleHeaderJsDocPromptId } from './PromptIds';

/** Upper bounds on list lengths in the LLM output. */
export const MAX_REQUIRES_ENTRIES = 15;
export const MAX_PROVIDES_ENTRIES = 15;

/**
 * Target word count for @remarks. Kept short: the description, @requires and @provides
 * already carry the summary, so remarks only add what is not obvious from the code.
 */
const JSDOC_REMARKS_WORD_COUNT = 60;

/** Value passed to the prompt when the file has no legacy sentinel header. */
const NO_LEGACY_SUMMARY = '(none)';

/** Description instructions sent to the LLM, by description owner. */
const DESCRIPTION_INSTRUCTIONS: Record<EDescriptionOwner, string> = {
   [EDescriptionOwner.kHuman]:
      'The module already has a human-written description. Return null for description.',
   [EDescriptionOwner.kTool]:
      'The current description was generated earlier. Return an improved description of one or two sentences, or the same one if it is still accurate.',
   [EDescriptionOwner.kNone]:
      'The module has no description. Write one of one or two sentences saying what the module is for.'
};

/** JSON schema for the LLM output; also used to validate the response. */
export const JSDOC_OUTPUT_SCHEMA: Record<string, unknown> = {
   type: 'object',
   additionalProperties: false,
   properties: {
      description: { type: ['string', 'null'] },
      remarks: { type: 'string' },
      requires: {
         type: 'array',
         maxItems: MAX_REQUIRES_ENTRIES,
         items: {
            type: 'object',
            additionalProperties: false,
            properties: {
               module: { type: 'string', minLength: 1 },
               why: { type: 'string', minLength: 1 }
            },
            required: ['module', 'why']
         }
      },
      provides: {
         type: 'array',
         maxItems: MAX_PROVIDES_ENTRIES,
         items: {
            type: 'object',
            additionalProperties: false,
            properties: {
               symbol: { type: 'string', minLength: 1 },
               what: { type: 'string', minLength: 1 }
            },
            required: ['symbol', 'what']
         }
      }
   },
   required: ['description', 'remarks', 'requires', 'provides']
};

const ajv = new Ajv({ allErrors: true });
const validateOutput = ajv.compile<IGeneratedModuleDoc>(JSDOC_OUTPUT_SCHEMA);

function isBlank(text: string): boolean {
   return text.trim().length === 0;
}

/**
 * JSDoc-style module headers. Staleness is based on the source hash only; the
 * time window does not apply.
 */
export class JsDocHeaderStrategy implements IModuleHeaderStrategy {
   readonly style = EHeaderStyle.kJsDoc;
   readonly promptId = moduleHeaderJsDocPromptId;
   readonly outputSchema = JSDOC_OUTPUT_SCHEMA;
   readonly targetWordCount = JSDOC_REMARKS_WORD_COUNT;

   /**
    * Returns the module JSDoc block; falls back to a legacy sentinel block, then to the full source.
    */
   extractHeader(source: string): string {
      const doc = findModuleJsDoc(source);
      if (doc) {
         return source.substring(doc.startIndex, doc.endIndex);
      }
      return extractModuleHeaderBlock(source);
   }

   extractHeaderDate(source: string): Date | null {
      return findModuleJsDoc(source)?.stamp?.date ?? null;
   }

   staleReason(source: string, _options: IDocGenOptions): EHeaderStaleReason | null {
      const doc = findModuleJsDoc(source);
      // A leftover legacy sentinel header also counts as missing, so the file gets migrated.
      if (!doc || !doc.stamp || removeModuleHeaderBlocks(source).removedCount > 0) {
         return EHeaderStaleReason.kMissing;
      }
      return doc.stamp.sourceHash === computeSourceHash(source) ? null : EHeaderStaleReason.kChanged;
   }

   buildPromptParameters(source: string, wordCount: number): Record<string, string> {
      const removal = removeModuleHeaderBlocks(source);
      const withoutLegacy = removal.source;
      const owner = findModuleJsDoc(withoutLegacy)?.descriptionOwner ?? EDescriptionOwner.kNone;
      return {
         moduleSource: withoutLegacy,
         legacySummary: removal.removedCount > 0 ? extractModuleHeaderBlock(source) : NO_LEGACY_SUMMARY,
         descriptionInstruction: DESCRIPTION_INSTRUCTIONS[owner],
         wordCount: String(wordCount)
      };
   }

   applyHeader(source: string, llmOutput: unknown, jobStartedAt: Date, filePath: string): IHeaderApplyResult {
      if (llmOutput === null || llmOutput === undefined) {
         return { source: null, warnings: ['LLM returned no usable JSON'], notes: [] };
      }
      if (!validateOutput(llmOutput)) {
         const detail = ajv.errorsText(validateOutput.errors);
         return { source: null, warnings: [`LLM output does not match the schema (${detail})`], notes: [] };
      }

      const generated: IGeneratedModuleDoc = {
         description: llmOutput.description,
         remarks: llmOutput.remarks,
         requires: llmOutput.requires.filter(entry => !isBlank(entry.module) && !isBlank(entry.why)),
         provides: llmOutput.provides.filter(entry => !isBlank(entry.symbol) && !isBlank(entry.what))
      };

      // Remove any legacy sentinel header first; its text was given to the LLM as background.
      const withoutLegacy = removeModuleHeaderBlocks(source);
      if (withoutLegacy.unclosed) {
         return { source: null, warnings: ['unclosed legacy sentinel header'], notes: [] };
      }
      const base = withoutLegacy.source;

      const existing = findModuleJsDoc(base);
      const moduleName = existing?.moduleName || path.basename(filePath).replace(/\.tsx?$/, '');
      const built = buildModuleJsDoc(
         existing,
         moduleName,
         generated,
         jobStartedAt,
         computeSourceHash(base),
         detectEol(base)
      );

      const notes: string[] = [];
      if (withoutLegacy.removedCount > 0) {
         notes.push('replaced legacy sentinel header with JSDoc');
      }
      if (built.foldedRemarks) {
         notes.push('moved hand-written @remarks into the module description');
      }
      return { source: replaceModuleJsDoc(base, built.text), warnings: [], notes };
   }
}
