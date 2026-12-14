// SPDX-License-Identifier: MIT
export type Part = 'drawing' | 'layout' | 'math' | 'mermaid';
export type DocKind = 'markdown' | 'text' | 'code';
export interface WrapOptions {
  kind?: DocKind;
  view?: 'draw' | 'notes';
  theme?: 'light' | 'dark';
  readable?: string;
  drawing?: string;
  drawingName?: string;
  base?: string;
  baseName?: string;
  by?: string;
  at?: string;
  return?: string;
  return_expires_at?: string;
  ledger?: unknown;
  authorship?: unknown;
}
export interface Unwrapped {
  /** The exact carried source, or null for a page without one. */
  text: string | null;
  name: string | null;
  kind: DocKind | null;
  view: 'draw' | 'notes' | null;
  theme: 'light' | 'dark' | null;
  drawing: string | null;
  drawingName: string | null;
  base: string | null;
  baseName: string | null;
  baseSha256: string | null;
  baseRevision: string | null;
  by: string | null;
  at: string | null;
  return: string | null;
  return_expires_at: string | null;
  ledger: unknown;
  authorship: unknown;
  comparisonBase: unknown;
  html: string;
}
/** Markdown to a page in one call: the editor this package carries, cut to what the document displays with. */
export function writePage(text: string, name?: string, options?: WrapOptions & {include?: Part[]}): Promise<string>;
/** Puts the document into a Rapier page you supply (for example a carry() of the packaged page). */
export function wrap(pageHtml: string, text: string, name?: string, options?: WrapOptions): string;
/** Reads the exact document back out of a page. */
export function unwrap(pageHtml: string): Unwrapped;
/** The page with only the named parts inline. */
export function carry(pageHtml: string, include?: Part[]): string;
/** The parts a document displays with: math, mermaid. */
export function portableNeeds(text: string, options?: {base?: string; flowchart?: (source: string) => boolean}): Part[];
export function encodeCarried(text: string): string;
export function decodeCarried(text: string): string;
/** The command line: rapier-html <document.md> [out.html] [options]. Resolves the written path, or null for --help. */
export function main(argv: string[], pagesDir: string, options?: {log?: (line: string) => void}): Promise<string | null>;
