import {FEEDBACK_WORDS, feedbackUrl} from './feedback-link.mjs';

export const FEEDBACK_SOURCE = 'jxl-obsidian';
export const FEEDBACK = FEEDBACK_WORDS;

// The link for one report. Throws the words to show when the report is not ready.
export const reportLink = (kind: string, message: string, version: string): string =>
  feedbackUrl({kind, message, version, source: FEEDBACK_SOURCE});
