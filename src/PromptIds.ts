/**
 * @module PromptIds
 * UUID constants identifying each LLM prompt used by the documentation generator.
 * These IDs correspond to entries in Prompts.json.
 *
 * @provides moduleHeaderCommentPromptId - Selects the prompt for a TypeScript file header.
 * @provides c4ComponentDiagramPromptId, c4ContextDiagramPromptId - Select the prompts for Mermaid
 * C4 Component and Context diagrams, respectively.
 * @provides c4ComponentRollupPromptId, c4ContextRollupPromptId - Select the prompts that
 * consolidate subdirectory Component and Context documentation into root summaries, respectively.
 * @provides moduleHeaderJsDocPromptId - Selects the prompt for structured JSDoc module header
 * content.
 * @autodoc 2026-11-28 src=c7c15566
 */
// Copyright (c) 2025, 2026 Jon Verrier
/** Prompt for generating a module-level header comment for a TypeScript file. */
export const moduleHeaderCommentPromptId = 'a1d4e7f2-3b8c-4f0e-9d2a-5c6b7e8f1a2b';

/** Prompt for generating a C4 Component architecture diagram in Mermaid format. */
export const c4ComponentDiagramPromptId  = 'b2e5f8a3-4c9d-5g1f-0e3b-6d7c8f9g2b3c';

/** Prompt for generating a C4 Context architecture diagram in Mermaid format. */
export const c4ContextDiagramPromptId    = 'c3f6g9b4-5d0e-6h2g-1f4c-7e8d9g0h3c4d';

/** Prompt for rolling up subdirectory C4 Component README files into a root summary. */
export const c4ComponentRollupPromptId   = 'd4a7b0c3-5e6f-7a8b-9c0d-1e2f3a4b5c6d';

/** Prompt for rolling up subdirectory C4 Context README files into a root summary. */
export const c4ContextRollupPromptId     = 'e5b8c1d4-6f7a-8b9c-0d1e-2f3a4b5c6d7e';

/** Prompt for generating structured content for a JSDoc module header. */
export const moduleHeaderJsDocPromptId   = '9ddc824f-7091-449d-924f-7dd8633e8cd0';
