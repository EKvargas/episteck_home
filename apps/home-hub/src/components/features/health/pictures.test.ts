import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The test runner cannot load JSX, so this reads the text of the module; tsc holds the same record against PICTURES.
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const source = read('./pictures.tsx');
const { pictures } = JSON.parse(read('../../../../test-support/health-fixture.json')) as { pictures: string[] };

test('every name that a card can have is a drawing, and no drawing has another name', () => {
  const drawings = source.slice(source.indexOf('const DRAWINGS'));
  assert.deepEqual([...drawings.matchAll(/^ {2}([A-Z_]+): \{$/gm)].map(([, name]) => name).sort(), pictures.toSorted());
});

test('the drawings take their colors from the theme', () => {
  assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|rgba?\(|(?:fill|stroke)="(?!none)/i);
  assert.doesNotMatch(read('./pictures.module.css'), /#[0-9a-f]{3,8}\b|rgba?\(/i);
});
