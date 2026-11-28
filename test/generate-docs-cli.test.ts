/**
 * @module generate-docs-cli.test
 * Unit tests for CLI argument parsing.
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { expect } from 'expect';
import { InvalidParameterError } from '@jonverrier/prompt-repository';
import { EC4DiagramType, EHeaderStyle, ETimeWindow } from '../src/DocGenTypes';
import { DEFAULT_C4_OUTPUT_FILES } from '../src/C4ReadmeUtils';
import { parseArgs } from '../src/generate-docs-cli';

describe('generate-docs-cli.parseArgs', () => {
   it('parses required flags and defaults output filenames', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts', '*.tsx',
         '--one-month',
         '--c4component'
      ]);

      expect(options.rootDir).toBe('./src');
      expect(options.fileSpecs).toEqual(['*.ts', '*.tsx']);
      expect(options.timeWindow).toBe(ETimeWindow.kOneMonth);
      expect(options.c4DiagramTypes).toEqual([EC4DiagramType.kComponent]);
      expect(options.rollup).toBe(false);
      expect(options.componentOutputFile).toBe(DEFAULT_C4_OUTPUT_FILES[EC4DiagramType.kComponent]);
      expect(options.contextOutputFile).toBe(DEFAULT_C4_OUTPUT_FILES[EC4DiagramType.kContext]);
   });

   it('parses custom output filenames', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--c4component',
         '--c4context',
         '--component-file', 'ARCHITECTURE.Component.md',
         '--context-file', 'ARCHITECTURE.Context.md'
      ]);

      expect(options.componentOutputFile).toBe('ARCHITECTURE.Component.md');
      expect(options.contextOutputFile).toBe('ARCHITECTURE.Context.md');
   });

   it('parses rollup when a diagram type is requested', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--two-weeks',
         '--c4context',
         '--rollup'
      ]);

      expect(options.rollup).toBe(true);
      expect(options.c4DiagramTypes).toEqual([EC4DiagramType.kContext]);
   });

   it('rejects README.md as component output file', () => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--c4component',
         '--component-file', 'README.md'
      ])).toThrow(InvalidParameterError);
   });

   it('rejects path-like output filenames', () => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--c4component',
         '--context-file', 'docs/README.Context.md'
      ])).toThrow(InvalidParameterError);
   });

   it('rejects rollup without diagram flags', () => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--rollup'
      ])).toThrow(InvalidParameterError);
   });

   it('rejects multiple time-window flags', () => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week', '--two-weeks'
      ])).toThrow(InvalidParameterError);
   });

   it('parses --dry-run and --skip-headers', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--c4component',
         '--dry-run',
         '--skip-headers'
      ]);

      expect(options.dryRun).toBe(true);
      expect(options.skipHeaders).toBe(true);
   });

   it('parses --diagrams-only as an alias for --skip-headers', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-month',
         '--c4context',
         '--diagrams-only'
      ]);

      expect(options.skipHeaders).toBe(true);
   });

   it('parses --design-file for rollup context', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--c4component',
         '--rollup',
         '--design-file', 'DESIGN.md'
      ]);

      expect(options.designFile).toBe('DESIGN.md');
   });

   it('rejects --skip-headers without diagram flags', () => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--skip-headers'
      ])).toThrow(InvalidParameterError);
   });

   it('defaults stripHeaders to false', () => {
      const options = parseArgs(['--dir', './src', '--files', '*.ts', '--one-week']);
      expect(options.stripHeaders).toBe(false);
   });

   it('parses --strip-headers without a time-window flag', () => {
      const options = parseArgs(['--dir', './src', '--files', '*.ts', '*.tsx', '--strip-headers']);
      expect(options.stripHeaders).toBe(true);
      expect(options.dryRun).toBe(false);
      expect(options.timeWindow).toBe(ETimeWindow.kOneMonth);
   });

   it('parses --strip-headers with --dry-run and ignores time-window flags', () => {
      const options = parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--one-week',
         '--two-weeks',
         '--strip-headers',
         '--dry-run'
      ]);
      expect(options.stripHeaders).toBe(true);
      expect(options.dryRun).toBe(true);
   });

   it.each([
      [['--c4component']],
      [['--c4context']],
      [['--c4component', '--rollup']],
      [['--c4component', '--skip-headers']]
   ])('rejects --strip-headers combined with %p', (extra: string[]) => {
      expect(() => parseArgs([
         '--dir', './src',
         '--files', '*.ts',
         '--strip-headers',
         ...extra
      ])).toThrow(InvalidParameterError);
   });

   it('defaults --header-style to sentinel', () => {
      const options = parseArgs(['--dir', './src', '--files', '*.ts', '--one-week']);
      expect(options.headerStyle).toBe(EHeaderStyle.kSentinel);
   });

   it('parses --header-style sentinel', () => {
      const options = parseArgs(['--dir', './src', '--files', '*.ts', '--one-week', '--header-style', 'sentinel']);
      expect(options.headerStyle).toBe(EHeaderStyle.kSentinel);
   });

   it('parses --header-style jsdoc', () => {
      const options = parseArgs(['--dir', './src', '--files', '*.ts', '--one-week', '--header-style', 'jsdoc']);
      expect(options.headerStyle).toBe(EHeaderStyle.kJsDoc);
   });

   it.each([['JSDoc'], ['Sentinel'], ['tsdoc'], ['']])('rejects unknown --header-style value %p', (value: string) => {
      expect(() => parseArgs(['--dir', './src', '--files', '*.ts', '--one-week', '--header-style', value]))
         .toThrow(InvalidParameterError);
   });

   it('rejects --header-style without a value', () => {
      expect(() => parseArgs(['--dir', './src', '--files', '*.ts', '--one-week', '--header-style']))
         .toThrow(InvalidParameterError);
   });

   it('rejects --strip-headers combined with --header-style', () => {
      expect(() => parseArgs(['--dir', './src', '--files', '*.ts', '--strip-headers', '--header-style', 'sentinel']))
         .toThrow(InvalidParameterError);
   });

   it('still requires --dir and --files in strip mode', () => {
      expect(() => parseArgs(['--files', '*.ts', '--strip-headers'])).toThrow(InvalidParameterError);
      expect(() => parseArgs(['--dir', './src', '--strip-headers'])).toThrow(InvalidParameterError);
   });
});
