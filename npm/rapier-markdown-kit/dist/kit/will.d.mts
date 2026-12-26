// SPDX-License-Identifier: MIT
export type WillLaw = 'keep' | 'append' | 'edit';
export type WillFault = 'unpaired_marker';
export interface WillRegion {
  index: number; law: WillLaw; intent: string | null;
  openerStart: number; openerEnd: number; openerContentEnd: number;
  closerStart: number; closerEnd: number;
  start: number; end: number;
}
export interface WillMarker { kind: 'open' | 'close'; law: WillLaw | ''; intent: string | null; content: string; line?: number; start?: number; end?: number; contentEnd?: number; }
export interface Will {
  present: boolean;
  fault: WillFault | '';
  faults: {mode: WillFault; line: number; start: number; end: number}[];
  blocks: {start: number; end: number}[];
  markers: WillMarker[];
  regions: WillRegion[];
  text: string;
}
export function hasWillMarkers(text: string): boolean;
export function parseWill(text: string): Will;
export function willGovern(will: Will, start: number, end: number): WillLaw;
export function willRegionsIn(will: Will, start: number, end: number): WillRegion[];
export function willSpliceRefusal(will: Will, start: number, end: number, inserted: string):
  {law: WillLaw; rule: 'before_faulted' | 'marker_span_touched' | 'law_violated'; region?: number; faults?: {mode: WillFault; line: number}[]} | null;
export function willMarkerOf(line: string): WillMarker | null;
export function stripOneTerminator(text: string): string;
export interface WillSplice {pos: number; removed: string; inserted: string;}
export interface WillJournalRecord {
  id?: string;
  splices: readonly WillSplice[];
  transaction?: {
    id: string;
    operation?: string;
    reverts?: string | null;
    reapplies?: string | null;
    sourceTransactionId?: string | null;
    sourceTransactionIds?: readonly string[];
  };
}
export interface WillJournalRestore {
  initialSource: string;
  records: readonly WillJournalRecord[];
  selected: Iterable<string>;
}
export interface WillRestoreOptions {
  restores?: WillJournalRestore | null;
}
export interface WillTransitionOptions extends WillRestoreOptions {
  restored?: Map<number, number> | null;
}
export type WillTransitionRefusal =
  | {law: 'keep'; rule: 'before_faulted' | 'result_faulted'; faults: {mode: WillFault; line: number}[]; start: number; end: number}
  | {law: WillLaw; rule: 'marker_span_touched'; editIndex: number; region: number; start: number; end: number}
  | {law: 'keep'; rule: 'marker_sequence_mismatch'; start: number; end: number}
  | {law: 'keep' | 'append'; rule: 'law_violated'; region: number; start: number; end: number};
export function willOffsetBefore(rows: readonly WillSplice[], offset: number): number;
export function willTransition(beforeText: string, afterText: string, splices: readonly WillSplice[],
  markerSplices?: readonly WillSplice[], options?: WillTransitionOptions): WillTransitionRefusal | null;
export type WillEvaluation =
  | {outcome: 'applied'}
  | {outcome: 'invalid'; reason: 'precondition'}
  | ({outcome: 'refused'; reason: 'document_law'} & WillTransitionRefusal);
export function evaluateWill(beforeText: string, splices: readonly WillSplice[], options?: WillRestoreOptions): WillEvaluation;
