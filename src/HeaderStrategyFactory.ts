/**
 * @module HeaderStrategyFactory
 * Creates the IModuleHeaderStrategy for a requested EHeaderStyle.
 *
 * @remarks Each call creates a fresh strategy instance. Unsupported values throw
 * InvalidParameterError. A never assignment enforces exhaustive handling of EHeaderStyle at compile
 * time.
 * @requires @jonverrier/prompt-repository - Supplies InvalidParameterError for unsupported header
 * styles.
 * @requires ./DocGenTypes - Supplies EHeaderStyle values used to select a strategy.
 * @requires ./SentinelHeaderStrategy - Supplies the sentinel-style strategy implementation.
 * @requires ./JsDocHeaderStrategy - Supplies the JSDoc-style strategy implementation.
 * @provides HeaderStrategyFactory - Exposes static create to select and instantiate a module header
 * strategy.
 * @autodoc 2026-11-28 src=7def58a0
 */
// Copyright (c) 2025, 2026 Jon Verrier

import { InvalidParameterError } from '@jonverrier/prompt-repository';

import { EHeaderStyle } from './DocGenTypes';
import { IModuleHeaderStrategy } from './ModuleHeaderStrategy';
import { SentinelHeaderStrategy } from './SentinelHeaderStrategy';
import { JsDocHeaderStrategy } from './JsDocHeaderStrategy';

/**
 * Factory for module header strategies.
 */
export class HeaderStrategyFactory {
   /**
    * Returns the strategy implementing the given header style.
    * @param style - Requested header style
    */
   static create(style: EHeaderStyle): IModuleHeaderStrategy {
      switch (style) {
         case EHeaderStyle.kSentinel:
            return new SentinelHeaderStrategy();
         case EHeaderStyle.kJsDoc:
            return new JsDocHeaderStrategy();
         default: {
            const unhandled: never = style;
            throw new InvalidParameterError(`Unsupported header style: ${String(unhandled)}`);
         }
      }
   }
}
