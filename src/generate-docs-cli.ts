#!/usr/bin/env node
/**
 * @module generate-docs-cli
 * Command-line entry point for the AutoDoc documentation generator.
 * Parses arguments, constructs IDocGenOptions, wires visitors via VisitorFactory,
 * and runs the DirectoryTreeTraverser.
 *
 * @remarks Importing the module does not start traversal. Strip mode ignores time-window flags and
 * rejects diagram, rollup, header-skipping and header-style options. Other modes require exactly
 * one time window. Rollup detects nested sources before creating visitors. Direct execution exits
 * with status 2 for invalid parameters and status 1 for other failures.
 * @requires @jonverrier/prompt-repository - Supplies InvalidParameterError for argument validation
 * and exit-status selection.
 * @requires ./DocGenTypes - Supplies runtime enums for time windows, diagram types and header
 * styles.
 * @requires ./VisitorFactory - Creates visitors for the selected processing options.
 * @requires ./DirectoryTreeTraverser - Supplies filesystem traversal, glob filtering and
 * nested-source detection.
 * @requires ./C4ReadmeUtils - Supplies default diagram output filenames and filename validation.
 * @provides parseArgs - Validates CLI arguments and returns IDocGenOptions, defaulting to the
 * current process arguments.
 * @autodoc 2026-11-28 src=f9e58ae6
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { InvalidParameterError } from '@jonverrier/prompt-repository';
import { ETimeWindow, EC4DiagramType, EHeaderStyle, IDocGenOptions } from './DocGenTypes';
import { VisitorFactory } from './VisitorFactory';
import {
   DirectoryTreeTraverser,
   NodeDirectoryReader,
   MinimatchFileFilter,
   detectSubdirectorySources
} from './DirectoryTreeTraverser';
import {
   DEFAULT_C4_OUTPUT_FILES,
   validateC4OutputFilename
} from './C4ReadmeUtils';

/** Placeholder time window for strip mode, which does not use one. */
const STRIP_MODE_TIME_WINDOW = ETimeWindow.kOneMonth;

/** CLI names for each header style. Must cover every EHeaderStyle. */
const HEADER_STYLE_CLI_NAMES: Record<EHeaderStyle, string> = {
   [EHeaderStyle.kSentinel]: 'sentinel',
   [EHeaderStyle.kJsDoc]:    'jsdoc'
};

/** Header style used when --header-style is not given. */
const DEFAULT_HEADER_STYLE = EHeaderStyle.kSentinel;

/**
 * Maps a --header-style CLI value to its EHeaderStyle.
 * @param value - CLI value, e.g. "sentinel"
 * @returns The matching header style
 */
function parseHeaderStyle(value: string): EHeaderStyle {
   const entries = Object.entries(HEADER_STYLE_CLI_NAMES) as [EHeaderStyle, string][];
   const match = entries.find(([, name]) => name === value);
   if (!match) {
      const valid = entries.map(([, name]) => name).join(', ');
      throw new InvalidParameterError(`--header-style must be one of: ${valid}; got: ${value}`);
   }
   return match[0];
}

/**
 * Prints usage information to stdout.
 */
function printUsage(): void {
   console.log('Usage: auto-doc --dir <path> --files <spec...> <time-window> [options]');
   console.log('       auto-doc --dir <path> --files <spec...> --strip-headers [--dry-run]');
   console.log('');
   console.log('Required:');
   console.log('  --dir <path>         Root directory to traverse');
   console.log('  --files <spec...>    One or more glob file specs (e.g. "*.ts" "*.tsx")');
   console.log('');
   console.log('Time window (exactly one required, except with --strip-headers):');
   console.log('  --one-week           Regenerate headers older than 1 week');
   console.log('  --two-weeks          Regenerate headers older than 2 weeks');
   console.log('  --one-month          Regenerate headers older than 1 month');
   console.log('                       With --header-style jsdoc, headers refresh only when the source changes;');
   console.log('                       the time window then applies to generated C4 markdown only.');
   console.log('');
   console.log('Diagram flags (optional, may be combined):');
   console.log('  --c4component        Generate C4 Component diagrams');
   console.log('  --c4context          Generate C4 Context diagrams');
   console.log('  --rollup             Roll up subdirectory generated docs to scan root');
   console.log('');
   console.log('Safety flags (optional):');
   console.log('  --dry-run            Log files that would change; no LLM calls or writes');
   console.log('  --skip-headers       Skip module header updates (diagrams-only; requires a diagram flag)');
   console.log('  --diagrams-only      Alias for --skip-headers');
   console.log('');
   console.log('Cleanup mode:');
   console.log('  --strip-headers      Remove StrongAI generated header blocks from source files.');
   console.log('                       No LLM calls and no OPENAI_API_KEY needed. Combine with --dry-run');
   console.log('                       to list files only. Cannot be combined with diagram, rollup,');
   console.log('                       --skip-headers or --header-style flags; time-window flags are ignored.');
   console.log('');
   console.log('Header style (optional):');
   console.log(`  --header-style <style>   Module header style: ${Object.values(HEADER_STYLE_CLI_NAMES).join(' | ')} (default: ${HEADER_STYLE_CLI_NAMES[DEFAULT_HEADER_STYLE]})`);
   console.log('');
   console.log('Output filenames (optional):');
   console.log(`  --component-file <name>  Component doc basename (default: ${DEFAULT_C4_OUTPUT_FILES.kComponent})`);
   console.log(`  --context-file <name>    Context doc basename (default: ${DEFAULT_C4_OUTPUT_FILES.kContext})`);
   console.log('');
   console.log('Rollup context (optional):');
   console.log('  --design-file <path>     Human-authored design intent for rollup (default: auto-detect Design.md/DESIGN.md)');
   console.log('');
   console.log('  --help, -h           Show this help message');
}

/**
 * Parses CLI arguments into an IDocGenOptions structure.
 * @param args - Arguments to parse (defaults to process.argv after node executable)
 * @returns Parsed options
 */
export function parseArgs(args: string[] = process.argv.slice(2)): IDocGenOptions {
   let rootDir: string | null = null;
   const fileSpecs: string[]            = [];
   const timeWindowFlags: ETimeWindow[] = [];
   const c4DiagramTypes: EC4DiagramType[] = [];
   let rollup = false;
   let dryRun = false;
   let skipHeaders = false;
   let stripHeaders = false;
   let headerStyle: EHeaderStyle | undefined;
   let componentOutputFile = DEFAULT_C4_OUTPUT_FILES[EC4DiagramType.kComponent];
   let contextOutputFile   = DEFAULT_C4_OUTPUT_FILES[EC4DiagramType.kContext];
   let designFile: string | undefined;

   for (let i = 0; i < args.length; i++) {
      const arg = args[i];

      switch (arg) {
         case '--help':
         case '-h':
            printUsage();
            process.exit(0);
            break;

         case '--dir':
            if (i + 1 >= args.length) {
               throw new InvalidParameterError('--dir requires a path argument');
            }
            rootDir = args[++i];
            break;

         case '--files':
            while (i + 1 < args.length && !args[i + 1].startsWith('--')) {
               fileSpecs.push(args[++i]);
            }
            if (fileSpecs.length === 0) {
               throw new InvalidParameterError('--files requires at least one glob spec');
            }
            break;

         case '--one-week':
            timeWindowFlags.push(ETimeWindow.kOneWeek);
            break;

         case '--two-weeks':
            timeWindowFlags.push(ETimeWindow.kTwoWeeks);
            break;

         case '--one-month':
            timeWindowFlags.push(ETimeWindow.kOneMonth);
            break;

         case '--c4component':
            c4DiagramTypes.push(EC4DiagramType.kComponent);
            break;

         case '--c4context':
            c4DiagramTypes.push(EC4DiagramType.kContext);
            break;

         case '--rollup':
            rollup = true;
            break;

         case '--dry-run':
            dryRun = true;
            break;

         case '--skip-headers':
         case '--diagrams-only':
            skipHeaders = true;
            break;

         case '--strip-headers':
            stripHeaders = true;
            break;

         case '--header-style':
            if (i + 1 >= args.length) {
               throw new InvalidParameterError('--header-style requires a style argument');
            }
            headerStyle = parseHeaderStyle(args[++i]);
            break;

         case '--component-file':
            if (i + 1 >= args.length) {
               throw new InvalidParameterError('--component-file requires a filename argument');
            }
            componentOutputFile = args[++i];
            break;

         case '--context-file':
            if (i + 1 >= args.length) {
               throw new InvalidParameterError('--context-file requires a filename argument');
            }
            contextOutputFile = args[++i];
            break;

         case '--design-file':
            if (i + 1 >= args.length) {
               throw new InvalidParameterError('--design-file requires a path argument');
            }
            designFile = args[++i];
            break;

         default:
            throw new InvalidParameterError(`Unknown argument: ${arg}`);
      }
   }

   if (!rootDir) {
      throw new InvalidParameterError('--dir is required');
   }

   if (fileSpecs.length === 0) {
      throw new InvalidParameterError('--files is required with at least one spec');
   }

   if (stripHeaders) {
      if (c4DiagramTypes.length > 0) {
         throw new InvalidParameterError('--strip-headers cannot be combined with --c4component or --c4context');
      }
      if (rollup) {
         throw new InvalidParameterError('--strip-headers cannot be combined with --rollup');
      }
      if (skipHeaders) {
         throw new InvalidParameterError('--strip-headers cannot be combined with --skip-headers');
      }
      if (headerStyle !== undefined) {
         throw new InvalidParameterError('--strip-headers cannot be combined with --header-style');
      }
   } else {
      if (timeWindowFlags.length === 0) {
         throw new InvalidParameterError('Exactly one time-window flag is required: --one-week, --two-weeks, or --one-month');
      }

      if (timeWindowFlags.length > 1) {
         throw new InvalidParameterError('Only one time-window flag may be specified');
      }
   }

   if (rollup && c4DiagramTypes.length === 0) {
      throw new InvalidParameterError('--rollup requires at least one of --c4component or --c4context');
   }

   if (skipHeaders && c4DiagramTypes.length === 0) {
      throw new InvalidParameterError('--skip-headers requires at least one of --c4component or --c4context');
   }

   validateC4OutputFilename(componentOutputFile, '--component-file');
   validateC4OutputFilename(contextOutputFile, '--context-file');

   return {
      rootDir,
      fileSpecs,
      // Strip mode ignores the time window; fall back to a default so the option stays well-formed.
      timeWindow: timeWindowFlags[0] ?? STRIP_MODE_TIME_WINDOW,
      c4DiagramTypes,
      rollup,
      hasSubdirectorySources: false,
      componentOutputFile,
      contextOutputFile,
      jobStartedAt: new Date(),
      dryRun,
      skipHeaders,
      stripHeaders,
      headerStyle: headerStyle ?? DEFAULT_HEADER_STYLE,
      designFile
   };
}

/**
 * Main entry point.
 */
async function main(): Promise<void> {
   const options  = parseArgs();
   const directoryReader = new NodeDirectoryReader();
   const fileFilter      = new MinimatchFileFilter();

   if (options.rollup) {
      options.hasSubdirectorySources = await detectSubdirectorySources(
         options.rootDir,
         options.fileSpecs,
         directoryReader,
         fileFilter
      );
   }

   const visitors = VisitorFactory.createAll(options);
   const traverser = new DirectoryTreeTraverser(
      visitors,
      directoryReader,
      fileFilter
   );

   if (options.stripHeaders) {
      console.log(`Stripping module headers in: ${options.rootDir}`);
   } else {
      console.log(`Generating docs for: ${options.rootDir}`);
   }
   console.log(`File specs: ${options.fileSpecs.join(', ')}`);
   if (!options.stripHeaders) {
      console.log(`Time window: ${options.timeWindow}`);
      console.log(`Header style: ${HEADER_STYLE_CLI_NAMES[options.headerStyle]}`);
   }
   if (options.c4DiagramTypes.length > 0) {
      console.log(`C4 diagram types: ${options.c4DiagramTypes.join(', ')}`);
      console.log(`Component output file: ${options.componentOutputFile}`);
      console.log(`Context output file: ${options.contextOutputFile}`);
   }
   if (options.rollup) {
      console.log('Rollup: enabled');
      if (options.designFile) {
         console.log(`Rollup design file: ${options.designFile}`);
      } else {
         console.log('Rollup design file: auto-detect Design.md/DESIGN.md');
      }
      if (options.hasSubdirectorySources) {
         console.log('Rollup: root per-directory C4 skipped (nested sources detected)');
      }
   }
   if (options.skipHeaders) {
      console.log('Module headers: skipped (--skip-headers)');
   }
   if (options.dryRun) {
      console.log('Dry run: no files will be written');
   }
   console.log('');

   await traverser.traverse(options);
   console.log('Done.');
}

if (require.main === module) {
   main().catch((error: unknown) => {
      if (error instanceof InvalidParameterError) {
         console.error(`Error: ${error.message}`);
         console.error('');
         printUsage();
         process.exit(2);
      }
      console.error('Unexpected error:', error);
      process.exit(1);
   });
}
