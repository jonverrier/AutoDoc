/**
 * @module DocGenTypes
 * Shared interfaces, enums, and constants for the automatic documentation generator.
 * Defines the options structure, visitor pattern interfaces, and I/O abstractions
 * used across all components of the doc-gen tool.
 *
 * @provides ETimeWindow - Selects the age threshold for regeneration.
 * @provides EC4DiagramType - Selects component or context diagram output.
 * @provides EHeaderStyle - Selects sentinel or JSDoc module headers.
 * @provides EVisitorPriority - Defines directory visitor execution order.
 * @provides IDocGenOptions - Carries job configuration for traversal and documentation generation.
 * @provides DRY_RUN_LOG_PREFIX - Identifies log messages describing planned updates.
 * @provides IDirectoryReader - Defines asynchronous directory listing and directory checks.
 * @provides IFileFilter - Defines filename matching against glob patterns.
 * @provides IFileReader - Defines text file reads and optional modification-time lookup.
 * @provides IFileWriter - Defines asynchronous text file writes.
 * @provides IDirectoryVisitor - Defines prioritized processing of matching files within directories
 * and an optional finalization hook.
 * @autodoc 2026-11-28 src=40814971
 */
// Copyright (c) 2025, 2026 Jon Verrier
/**
 * Time window controlling which files are considered stale and need regeneration.
 */
export enum ETimeWindow {
   kOneWeek  = 'kOneWeek',
   kTwoWeeks = 'kTwoWeeks',
   kOneMonth = 'kOneMonth'
}

/**
 * Types of C4 architecture diagrams that can be generated.
 */
export enum EC4DiagramType {
   kComponent = 'kComponent',
   kContext   = 'kContext'
}

/**
 * Supported module header styles.
 * kSentinel: LLM text in `//` lines between StrongAI sentinel markers (default).
 * kJsDoc: one standard JSDoc `@module` block, enhanced with tool-owned tags.
 */
export enum EHeaderStyle {
   kSentinel = 'kSentinel',
   kJsDoc    = 'kJsDoc'
}

/**
 * Priority order for directory visitors. Lower number = runs first.
 * kFirst: module header comment visitor
 * kSecond: C4 diagram visitor (runs after headers are up-to-date)
 */
export enum EVisitorPriority {
   kFirst  = 1,
   kSecond = 2,
   kThird  = 3,
   kFourth = 4
}

/**
 * Options parsed from the command line, passed to traverser and visitors.
 * @property rootDir - Root directory to traverse
 * @property fileSpecs - Glob-style file specs, e.g. ['*.ts', '*.tsx']
 * @property timeWindow - Staleness window: regenerate files older than this
 * @property c4DiagramTypes - Which C4 diagram types to generate (empty = none)
 * @property rollup - When true, synthesize root-level README files from subdirectory docs
 * @property hasSubdirectorySources - True when matching source files exist below rootDir
 * @property componentOutputFile - Basename for generated Component markdown (default Strong AI convention)
 * @property contextOutputFile - Basename for generated Context markdown (default Strong AI convention)
 * @property jobStartedAt - Timestamp when the job was started, used for staleness checks
 * @property dryRun - When true, log planned updates without LLM calls or file writes
 * @property skipHeaders - When true, omit ModuleHeaderVisitor (diagrams-only mode)
 * @property stripHeaders - When true, run only StripHeaderVisitor to remove legacy sentinel headers (no LLM)
 * @property headerStyle - Module header style used to write and read headers
 * @property designFile - Optional explicit human-authored design intent file for rollup context
 */
export interface IDocGenOptions {
   rootDir: string;
   fileSpecs: string[];
   timeWindow: ETimeWindow;
   c4DiagramTypes: EC4DiagramType[];
   rollup: boolean;
   hasSubdirectorySources: boolean;
   componentOutputFile: string;
   contextOutputFile: string;
   jobStartedAt: Date;
   dryRun: boolean;
   skipHeaders: boolean;
   stripHeaders: boolean;
   headerStyle: EHeaderStyle;
   designFile?: string;
}

/** Prefix for dry-run log lines written to stdout. */
export const DRY_RUN_LOG_PREFIX = 'auto-doc: dry-run:';

/**
 * Abstraction over the filesystem directory listing, enabling test mocking.
 */
export interface IDirectoryReader {
   /**
    * Lists all entries (files and subdirectory names) directly within a directory.
    * @param dirPath - Absolute path to the directory
    * @returns Array of entry names (not full paths)
    */
   listDirectory(dirPath: string): Promise<string[]>;

   /**
    * Returns true if the given path is a directory.
    * @param itemPath - Absolute path to check
    */
   isDirectory(itemPath: string): Promise<boolean>;
}

/**
 * Abstraction over glob-style file matching, enabling test mocking.
 */
export interface IFileFilter {
   /**
    * Returns true if the filename matches any of the provided glob specs.
    * @param filename - Filename only (not a full path)
    * @param specs - Array of glob patterns, e.g. ['*.ts', '*.tsx']
    */
   matches(filename: string, specs: string[]): boolean;
}

/**
 * Abstraction over file reading, enabling test mocking.
 */
export interface IFileReader {
   /**
    * Reads the full text content of a file.
    * @param filePath - Absolute path to the file
    */
   readFile(filePath: string): Promise<string>;

   /**
    * Returns the last-modified time for a file, or null when unavailable.
    * Optional; not used for staleness (rollup freshness is based on a hash of its inputs).
    * @param filePath - Absolute path to the file
    */
   getFileModifiedTime?(filePath: string): Promise<Date | null>;
}

/**
 * Abstraction over file writing, enabling test mocking.
 */
export interface IFileWriter {
   /**
    * Writes text content to a file, overwriting if it already exists.
    * @param filePath - Absolute path to the file
    * @param content - Text content to write
    */
   writeFile(filePath: string, content: string): Promise<void>;
}

/**
 * Interface that all directory visitors must implement.
 * Visitors are registered with the DirectoryTreeTraverser and called for each
 * directory that contains matching files.
 */
export interface IDirectoryVisitor {
   /** Controls the order in which visitors are called within a directory. Lower = first. */
   readonly priority: EVisitorPriority;

   /** Glob-style file specs this visitor is interested in. */
   readonly fileSpecs: string[];

   /**
    * Called for each directory that has at least one file matching this visitor's fileSpecs.
    * @param directoryPath - Absolute path to the directory being visited
    * @param filePaths - Absolute paths of the files in this directory that matched fileSpecs
    * @param options - The parsed CLI options for this job
    */
   visit(directoryPath: string, filePaths: string[], options: IDocGenOptions): Promise<void>;

   /**
    * Optional hook invoked once after the full directory tree has been traversed.
    * @param options - The parsed CLI options for this job
    */
   finalize?(options: IDocGenOptions): Promise<void>;
}
