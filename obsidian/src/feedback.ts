import {FEEDBACK_WORDS, feedbackUrl} from './feedback-link.mjs';

export const FEEDBACK_SOURCE = 'jxl-obsidian';
export const FEEDBACK = FEEDBACK_WORDS;

export const reportLink = (kind: string, message: string, version: string): string =>
  feedbackUrl({kind, message, version, source: FEEDBACK_SOURCE});
