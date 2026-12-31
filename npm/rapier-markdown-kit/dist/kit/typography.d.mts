// SPDX-License-Identifier: MIT
import type {BandSlot} from './model.mjs';

export interface TypographyApplyResult {
  changed: number;
  released: number;
  pending: boolean;
  prepared: number;
}
export interface InitialRange {start: number; end: number; text: string}
export interface FreeRows {lineHeight: number; rows: readonly (readonly BandSlot[])[]}
export interface TypographyController {
  apply(root: Element | Document | DocumentFragment, options?: {all?: boolean; editing?: boolean}): TypographyApplyResult;
  clear(root: Element | Document | DocumentFragment, options?: {forget?: boolean; keepSelection?: boolean}): void;
  clearSelection(root: Element | Document | DocumentFragment): number;
  firstLineEnd(paragraph: Element | null | undefined): number | null;
  initialRange(input: string | Pick<Node, 'textContent'> | null | undefined): InitialRange | null;
  protectInitial(root: Element | Document | DocumentFragment): void;
  invalidateFonts(document?: Document | null): number;
  retire(root: Element | Document | DocumentFragment, options?: {documentChanged?: boolean}): void;
  fitRows(paragraph: Element, rows: FreeRows): boolean;
  leaveRows(paragraph: Element): void;
}
export function createTypography(): TypographyController;
