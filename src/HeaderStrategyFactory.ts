/**
 * @module HeaderStrategyFactory
 * Creates the IModuleHeaderStrategy for a requested EHeaderStyle.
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
