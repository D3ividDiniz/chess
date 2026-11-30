import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile('public/js/history-import.js', 'utf8');
const { resumeImport } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
test('resumes from the month following the last saved month', () => {
  assert.deepEqual(resumeImport(['2026/11', '2026/10', '2026/09'], { lastMonth: '2026/11', imported: 158 }), { startIndex: 1, imported: 158 });
});
test('safely starts over when the checkpoint month is missing', () => {
  assert.deepEqual(resumeImport(['2026/11'], { lastMonth: '2026/10', imported: 100 }), { startIndex: 0, imported: 0 });
});
