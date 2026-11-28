# Plan: JSDoc Module Header Strategy

Status: **steps 0 (strip mode), 1 (strategy interface), 2 (`--header-style` flag), 3 (JSDoc parsing and assembly), 4 (prompt and strategy), 5 (integration tests), 6 (e2e test) and 7 (docs) implemented. The plan is complete**. Implementation-ready plan for adding a second, JSDoc-native module header mode alongside the existing sentinel mode.

---

## Problem

`ModuleHeaderVisitor` inserts a `// ===Start StrongAI Generated Comment (YYYYMMDD)===` … `// ===End …===` block after the `@module` JSDoc. In files that already have a hand-written `/** @module … */` block, the two overlap (see `src/VisitorFactory.ts`, `src/DocGenTypes.ts` in this repo). The sentinel block is also non-standard: editors, TypeDoc and linters ignore it.

## Goal

A selectable **header strategy**:

| Strategy | Flag | Behaviour |
|----------|------|-----------|
| `sentinel` (default) | `--header-style sentinel` | Current behaviour, unchanged |
| `jsdoc` | `--header-style jsdoc` | Maintains one standard `/** @module … */` block per `.ts`/`.tsx` file, enhancing what is already there |

Non-goals: other languages, changing C4/rollup prompts beyond their input, rewriting non-module JSDoc.

---

## Core design principle: the LLM never rewrites human text

The LLM must not have to "remember to preserve" anything. Instead:

1. The JSDoc block is split into **human-owned** and **tool-owned** parts.
2. The LLM returns **structured data** (JSON via forced tool call), never comment syntax.
3. Code assembles the block deterministically; human-owned parts are copied through byte-for-byte.
4. A post-assembly check asserts human-owned parts are unchanged, else the write is aborted.

### Block layout

```ts
/**
 * @module VisitorFactory
 * Builds the production visitor set and file I/O adapters.   ← description
 *
 * @see DESIGN.md                                              ← human tag (passed through)
 * @remarks                                                    ← tool-owned
 * createAll() wires ModuleHeaderVisitor, C4DiagramVisitor and
 * RollupC4Visitor with a shared chat driver and prompt repository.
 * @requires @jonverrier/prompt-repository - LLM driver and prompt expansion
 * @requires ./DocGenTypes - visitor and I/O contracts
 * @provides VisitorFactory - production visitor wiring
 * @provides NodeFileReader, NodeFileWriter - fs-backed I/O
 * @autodoc 2026-11-28 src=1a2b3c4d desc=9f8e7d6c              ← stamp
 */
```

Tool-owned tags are emitted in a fixed order at the end of the block: `@remarks`, `@requires`, `@provides`, `@autodoc`.

### Ownership rules

| Part | Owner | Rule |
|------|-------|------|
| `@module <name>` | Human (created by tool if absent, from filename) | Never changed once present |
| Description (text before first tag) | Hash-determined | If absent → LLM writes it, hash stored as `desc=`. If present and hash matches `desc=` → still tool-owned, may refresh. If hash differs or no `desc=` → **human-owned forever** |
| Any other tag (`@see`, `@example`, `@deprecated`, `@packageDocumentation`, …) | Human | Passed through verbatim, original order |
| `@remarks`, `@requires`, `@provides`, `@autodoc` | Tool | Regenerated on each refresh. Documented in README: "put permanent notes in the description, not in `@remarks`" |

Edge case: when a file is adopted for the first time (no `@autodoc` stamp yet) and already has a hand-written `@remarks`, that text is appended to the description as a paragraph, which makes it human-owned. The tool then owns a single `@remarks`. The fold is logged.

### Hashes

Hashes are deliberately short: change detection, not integrity. A collision only means a missed refresh, which the next edit to the file catches. Constant `STAMP_HASH_LENGTH = 8` (hex chars). The whole stamp line, ` * @autodoc 2026-11-28 src=1a2b3c4d desc=9f8e7d6c`, is about 50 characters, well under 80. A unit test asserts the stamp line stays under 80 characters.

- `src=` — first 8 hex chars of SHA-256 over the file with the module JSDoc block and any legacy sentinel block removed, CRLF→LF, trailing whitespace trimmed. Unaffected by our own write or by git checkout.
- `desc=` — same truncated SHA-256 over the normalised description text (leading ` * ` stripped, whitespace collapsed). Only written when the description is tool-owned.

---

## Freshness rule (jsdoc strategy)

**Decision: cheap path.** Headers are regenerated only when the source changes, never because of age. A file is stale when either:

1. No module JSDoc block, or no `@autodoc` stamp → `missing`
2. `src=` differs from the current source hash → `changed`

The stamp date is informational (and read by rollup via `extractHeaderDate`). The `--one-week/--two-weeks/--one-month` flags have no effect on jsdoc headers; they still apply to generated C4 READMEs. Usage text says so.

Dry-run logs the reason: `auto-doc: dry-run: would update module header (changed): <path>`.

Consequence: if a hash collision ever causes a miss, the header refreshes the next time the file is edited. That is acceptable.

---

## LLM contract

New prompt `ModuleHeaderJsDoc` in `Prompts.json` (new UUID in `PromptIds.ts`).

**Inputs:** full module source; existing description (marked human-owned or tool-owned); human tags (read-only context); legacy sentinel text if present (migration input); word-count target.

**Output** — *(as built)* JSON-schema structured output via `IChatDriver.getConstrainedModelResponse()` (returns parsed JSON, or the default `null` when parsing fails), validated with `ajv` against the same `JSDOC_OUTPUT_SCHEMA`:

```json
{
  "description": "string | null — null when description is human-owned",
  "remarks": "string",
  "requires": [{ "module": "string", "why": "string" }],
  "provides": [{ "symbol": "string", "what": "string" }]
}
```

Validation: required fields present, strings non-empty where required, arrays bounded (constant `MAX_REQUIRES_ENTRIES`, `MAX_PROVIDES_ENTRIES`), `description` must be `null` when human-owned (ignored otherwise). Any failure → log warning, leave file untouched, continue.

Assembly: wrap prose at constant `JSDOC_WRAP_COLUMN` (e.g. 100), prefix ` * `, escape `*/` as `*\/`, preserve file EOL style.

---

## Architecture changes

### New Layer 1 (foundation) modules

Pure parsing/formatting, no LLM or I/O — keeps visitors importing Layer 1 only per `DESIGN.md`.

| Module | Contents |
|--------|----------|
| `ModuleHeaderStrategy.ts` | `IModuleHeaderStrategy` interface, `EHeaderStaleReason` (`EHeaderStyle` is in `DocGenTypes`) |
| `SentinelHeaderStrategy.ts` | Thin adapter over existing `ModuleHeaderExtract.ts` (unchanged) |
| `JsDocHeaderExtract.ts` | Find/parse module JSDoc block, split description/tags, parse `@autodoc`, compute hashes, assemble block |
| `JsDocHeaderStrategy.ts` | Implements interface on top of `JsDocHeaderExtract` |
| `HeaderStrategyFactory.ts` | `create(EHeaderStyle): IModuleHeaderStrategy` with exhaustive switch |

`crypto` (Node built-in) is used for hashing — note the exception in `DESIGN.md` Layer 1 dependency rule.

### Interface sketch

```ts
export interface IModuleHeaderStrategy {
   readonly style: EHeaderStyle;
   readonly promptId: string;
   /** Header text fed to C4 / rollup prompts. Falls back to full source. */
   extractHeader(source: string): string;
   /** Date of last generation, or null. (No longer used by rollup staleness.) */
   extractHeaderDate(source: string): Date | null;
   /** Null when fresh; otherwise why regeneration is needed. */
   staleReason(source: string, options: IDocGenOptions): EHeaderStaleReason | null;
   /** Prompt parameters for this file (source, existing description, ownership, …). */
   buildPromptParameters(source: string, wordCount: number): Record<string, string>;
   /** Validates LLM output and returns updated source; throws InvalidOperationError on invalid output. */
   applyHeader(source: string, llmOutput: string, jobStartedAt: Date): string;
}
```

*(As built.)* The strategy declares `outputSchema` (null for plain text). When it is set, the visitor calls `getConstrainedModelResponse` with that schema and a `null` default. `applyHeader(source, llmOutput, jobStartedAt, filePath)` returns `{ source | null, warnings, notes }` rather than throwing on bad output.

### Changes to existing modules

| Module | Change |
|--------|--------|
| `DocGenTypes.ts` | `EHeaderStyle` enum and `headerStyle: EHeaderStyle` in `IDocGenOptions` (the enum lives here to avoid a circular import) |
| `generate-docs-cli.ts` | Parse `--header-style sentinel\|jsdoc`, default `sentinel`; usage text; summary log line |
| `VisitorFactory.ts` | Build strategy once via `HeaderStrategyFactory`, inject into all three visitors |
| `ModuleHeaderVisitor.ts` | Delegate staleness, prompt params and apply to strategy. Insertion-point logic moves into `SentinelHeaderStrategy` |
| `C4DiagramVisitor.ts` | Replace `extractModuleHeaderBlock` with `strategy.extractHeader` |
| `RollupC4Visitor.ts` | Replace extract/date calls with strategy equivalents |
| `Prompts.json`, `PromptIds.ts` | Add `ModuleHeaderJsDoc` prompt |
| `test/testDocGenOptions.ts` | Default `headerStyle: kSentinel` |

`ModuleHeaderExtract.ts` stays as-is (still used by the sentinel strategy and by jsdoc migration to strip legacy blocks).

### Migration (sentinel → jsdoc)

When the jsdoc strategy rewrites a file containing a legacy sentinel block:

1. Its text is passed to the LLM as `legacyHeader` input.
2. `stripModuleHeaderBlocks()` removes it.
3. The new JSDoc block replaces/creates the module block.

So one `--header-style jsdoc` run cleans up a repo like this one.

---

## Strip mode (remove legacy sentinel comments)

A mode with no LLM call that removes every `// ===Start StrongAI Generated Comment (…)===` … `// ===End StrongAI Generated Comment===` block. Use it to back out of AutoDoc headers entirely, or to clean a repo before or after switching to `jsdoc`.

```bash
auto-doc --dir ./src --files "*.ts" "*.tsx" --strip-headers            # rewrite files
auto-doc --dir ./src --files "*.ts" "*.tsx" --strip-headers --dry-run  # list files only
```

**Behaviour**

- A new `StripHeaderVisitor` (Layer 3, priority `kFirst`) is chosen by `VisitorFactory` when `options.stripHeaders` is set. It is the only visitor in the run.
- It calls a new `removeModuleHeaderBlocks()` in `ModuleHeaderExtract`, which also tidies the blank lines at the seam (see below). It keeps a JSDoc `*/` that shares a line with the opening sentinel. `stripModuleHeaderBlocks()`, used by header regeneration, now delegates to it, so regeneration also keeps the JSDoc closed and no longer adds a blank line on each refresh. Files without a sentinel block are not rewritten, so their timestamps don't change.
- **No OpenAI key needed.** `VisitorFactory.createAll()` currently always builds the chat driver, and `OpenAIChatDriver` throws without `OPENAI_API_KEY`. In strip mode the factory skips building the chat driver and prompt repository.
- `--dry-run` prints `auto-doc: dry-run: would strip module header: <path>`. Both modes end with a summary line (`Stripped N of M files`).
- Hand-written JSDoc and comments are never touched. Only text between matching sentinels is removed. An unclosed opening sentinel is left in place with a warning, never guessed at.

**Whitespace.** When the visitor inserts a header it adds a blank-line separator before the block and `\n\n` after it. Stripping the block alone would leave about three blank lines. The strip collapses runs of blank lines at the removal point to at most one, so `strip(insert(x)) === x` for typical files. A test checks this round trip.

**CLI rules**

- `--strip-headers` cannot be combined with `--c4component`, `--c4context`, `--rollup` or `--skip-headers` (and `--header-style` once that flag exists). Any of these → `InvalidParameterError`.
- Time-window flags are not needed and are ignored, so the existing "a time window is required" check must allow strip mode.
- Help text explains the flag.

**Relationship to jsdoc mode.** `--header-style jsdoc` still strips legacy blocks itself and uses their text as input. Running `--strip-headers` first is optional; it just means the LLM starts without the old summary.

## Implementation steps

0. **Strip mode.** *(Done.)* It doesn't depend on the strategy work and can be merged first: `StripHeaderVisitor`, a `stripHeaders` option, CLI parsing and validation, factory wiring without a chat driver, and a whitespace tidy in `ModuleHeaderExtract`. About half a day including tests.
1. **Interface + sentinel adapter.** *(Done. `EHeaderStyle` has only `kSentinel` for now; `kJsDoc` is added with its strategy. Visitor constructors take the strategy as an optional last argument that defaults to sentinel. The sentinel-only visitor helpers and their tests moved to `SentinelHeaderStrategy`.)* Add `ModuleHeaderStrategy.ts`, `SentinelHeaderStrategy.ts`, `HeaderStrategyFactory.ts`; refactor the three visitors and `VisitorFactory` to use the strategy. No behaviour change — existing tests must pass unmodified apart from constructor wiring.
2. **CLI flag.** *(Done. Only `sentinel` is accepted for now; `jsdoc` is rejected as an unknown value until step 4 adds `EHeaderStyle.kJsDoc` and its CLI name. `--header-style` cannot be combined with `--strip-headers`.)* `--header-style`, `IDocGenOptions.headerStyle`, CLI tests (valid values, invalid value → `InvalidParameterError`, default).
3. **JSDoc parsing/assembly** *(Done. Uses `comment-parser` to parse and `word-wrap` to wrap; human lines are copied from comment-parser's original lines and checked by re-parsing the output. The source hash ignores blank lines as well as line endings and trailing spaces. New blocks go at the top of the file, after any shebang, because TypeDoc treats the first doc comment as the module comment. Text after `@module <name>` counts as the description; folded `@remarks` become a separate paragraph. Generated lines never start with `@`: they are joined to the previous line, or escaped as `\@` at the start of a paragraph.)* (`JsDocHeaderExtract.ts`) with thorough unit tests — see test list below. No LLM involved.
4. **Prompt + strategy** *(Done. `ModuleHeaderJsDoc` prompt, `JsDocHeaderStrategy`, ajv validation, `EHeaderStyle.kJsDoc` and the `jsdoc` CLI value. A file that still has a legacy sentinel block is stale in jsdoc mode, so it gets migrated. Dry-run logs now include the stale reason for both styles. Prompt templates must not contain literal braces, because prompt-repository treats `{…}` as placeholders.)* (`JsDocHeaderStrategy.ts`, new prompt, output validation).
5. **Integration tests** *(Done. A nested tree with `--rollup` and a `DESIGN.md`: JSDoc headers in every file, per-directory C4 in subdirectories only, a root rollup whose prompt includes the root file's JSDoc header and the design doc, migration of a legacy sentinel file with its text passed to the LLM, no header or per-directory C4 calls on a second run, only the edited file refreshed after a code change, and a dry run that changes nothing. One existing behaviour was found; see Known issues.)* through `DirectoryTreeTraverser` with mocked chat driver for `jsdoc` mode, including rollup.
6. **E2E test** *(Done. One real-LLM run over five fixtures: three plain files, `ScheduleCalculator.ts` with a hand-written `@module` block (`@see`, and an `@example` fence containing an `@` line), and `WorkoutNotifier.ts` with a legacy sentinel header. It checks that each output compiles (TypeScript `transpileModule` reports no syntax errors), has one stamped module block named after the file and no sentinel; that code outside the header is unchanged; that every `@requires` names a real import and every `@provides` symbol appears in the file; that the human description and tags are kept; that the legacy file is migrated; that the C4 README is written; and that a second run rewrites nothing. About 35 s with `gpt-6.1-sol`.)* (real LLM) on a fixture with and without existing JSDoc.
7. **Docs:** *(Done. User guide in `MIGRATION.md` ("New in the next release": JSDoc headers, ownership, freshness, switching, lint and TSDoc config, `--strip-headers`, rollup freshness). `DESIGN.md` has a table of the file-format contracts. `README.md` gained the new flags, a "Module header styles" section and the new rollup rule; the `AGENTS.md` rule now only stops the tool writing to a scanned project's `README.md`.)* `DESIGN.md` (strategy layer, filesystem contract table, Layer 1 `crypto` exception), `AGENTS.md`, `README.md` usage, `MIGRATION.md` section, sample `tsdoc.json` / `eslint-plugin-jsdoc` config declaring `@provides` and `@autodoc`.

Step 1 is a safe, independently mergeable refactor.

---

## Test list (JsDocHeaderExtract / strategy)

- Finds module block within preamble; ignores later JSDoc; handles shebang and copyright line before/after block.
- File with no JSDoc → block created after shebang/copyright with `@module` from filename.
- Description present, no stamp → treated human-owned; `description: null` requested; output keeps it byte-identical.
- Description matches `desc=` → tool may replace; new `desc=` written.
- Description edited by human → hash mismatch → human-owned; preserved.
- Human tags (`@see`, `@example` with code, `@deprecated`) preserved verbatim and in order.
- Pre-existing human `@remarks` folded into description on first adoption.
- `src=` unchanged by our own write (idempotence: run twice, second run is fresh).
- `src=` unchanged by CRLF/LF conversion.
- Each stale reason: `missing`, `changed`. An old stamp with unchanged source is fresh.
- `*/` in LLM text escaped; long lines wrapped; CRLF files stay CRLF.
- Invalid LLM JSON / missing fields → file untouched, warning logged.
- Legacy sentinel block stripped and passed as migration input.
- Post-assembly guard: tampering with human part in a test double → write aborted.
- `extractHeader` output suitable for C4 prompts (prefixes stripped); `extractHeaderDate` reads `@autodoc` date.

---

## Test list (strip mode)

- `strip(insert(x)) === x` for files with a shebang, a copyright line, an `@module` block, all three, and none.
- A block merged onto a JSDoc `*/` line is removed and the JSDoc stays intact.
- A file with no sentinel block is not written (the writer mock is never called).
- An unclosed sentinel → file untouched, warning logged.
- CRLF files stay CRLF.
- `--dry-run` writes nothing and logs every file it would change.
- The factory builds no chat driver in strip mode (passes with `OPENAI_API_KEY` unset).
- The CLI rejects each incompatible flag; `--strip-headers` alone, with no time window, is valid.

## Known issues

- ~~**Root rollup regenerates more often than needed (both header styles).**~~ *Fixed.* `isRollupOutputStale()` compared day-granular dates with `>=`, so a rerun on the same day as the subdirectory READMEs always regenerated the rollup. The rollup README now carries a `<!-- StrongAIAutoDoc rollup inputs <hash> -->` line under its datestamp, and is regenerated only when it is missing, older than the time window, has no inputs stamp, or the hash of its inputs (diagram type, subdirectory summaries, root module headers, design context) has changed. Design file modification times are no longer used. Existing rollups without the stamp are regenerated once.

## Risks and mitigations

| Risk | Mitigation |
|------|-----------|
| LLM alters human prose | By construction it cannot: structured output + deterministic assembly + guard |
| Custom tags trip linters | Document `tsdoc.json` / `eslint-plugin-jsdoc` `definedTags` snippet |
| Regex mis-parses unusual JSDoc | Limit to the first `/** … */` in preamble; comprehensive fixtures; on parse ambiguity skip the file with a warning rather than guess |
| Structured-output support varies by provider | Uses `getConstrainedModelResponse` (OpenAI Responses API `json_schema` format; `@jonverrier/prompt-repository` 0.4.2, `EModel.kLarge` → `gpt-6.1-sol`). Output is re-validated with ajv; invalid output leaves the file unchanged with a warning |
| Prompt improvements never reach unchanged files | Add a `--force-headers` flag later if needed |

## Estimate

Roughly 2–3 days: step 1 ≈ half a day; steps 3–4 ≈ 1–1.5 days (mostly tests); remainder docs and e2e.
