import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FEEDBACK, FEEDBACK_SOURCE, reportLink} from '../src/feedback';

const read = (url: string) => {
  const [page, hash] = url.split('#r=');
  assert.equal(page, 'https://rapier.website/feedback');
  return JSON.parse(Buffer.from(hash!.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
};

test('Report makes a link with the kind, message, version and source', () => {
  const report = read(reportLink('idea', ' Show the saved size in the list. ', '1.2.0'));
  assert.equal(report.kind, 'idea');
  assert.equal(report.message, 'Show the saved size in the list.');
  assert.equal(report.version, '1.2.0');
  assert.equal(report.source, 'jxl-obsidian');
  assert.match(report.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(FEEDBACK_SOURCE, 'jxl-obsidian');
});
test('an empty report makes no link and says what to do', () => {
  assert.throws(() => reportLink('bug', '   ', '1.2.0'), new RegExp(FEEDBACK.empty));
});

test('FEEDBACK carries the exact reply note', () => {
  assert.equal(FEEDBACK.note, "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22");
});
