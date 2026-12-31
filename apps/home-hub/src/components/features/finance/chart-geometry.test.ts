import assert from 'node:assert/strict';
import test from 'node:test';
import { linePath, linePoints, nearestIndex, stackedBars } from './chart-geometry.ts';

const box = { width: 100, height: 60, top: 10, right: 10, bottom: 10, left: 10 };
const inside = (x: number, y: number) => x >= 0 && x <= box.width && y >= 0 && y <= box.height;

test('points are spread over the inner width, the largest value at the top', () => {
  assert.deepEqual(linePoints([0, 50, 100], box, { zero: false }), [{ x: 10, y: 50 }, { x: 50, y: 30 }, { x: 90, y: 10 }]);
  assert.deepEqual(linePoints([50, 100], box, { zero: true }), [{ x: 10, y: 30 }, { x: 90, y: 10 }]);
  assert.deepEqual(linePoints([-100, 0], box, { zero: true }), [{ x: 10, y: 50 }, { x: 90, y: 10 }]);
});

test('a given domain is shared by two series, and nothing leaves the box', () => {
  assert.deepEqual(linePoints([50, 500, -500], box, { zero: false, domain: [0, 100] }),
    [{ x: 10, y: 30 }, { x: 50, y: 10 }, { x: 90, y: 50 }]);
  assert.deepEqual(linePoints([0, 100], box, { zero: false, domain: [100, 0] }), [{ x: 10, y: 50 }, { x: 90, y: 10 }]);
});

test('one point, all equal values and null gaps give finite geometry', () => {
  assert.deepEqual(linePoints([], box, { zero: true }), []);
  assert.deepEqual(linePoints([7], box, { zero: false }), [{ x: 50, y: 30 }]);
  assert.deepEqual(linePoints([0, 0], box, { zero: true }), [{ x: 10, y: 50 }, { x: 90, y: 50 }]);
  assert.deepEqual(linePoints([5, 5], box, { zero: false }), [{ x: 10, y: 30 }, { x: 90, y: 30 }]);
  assert.deepEqual(linePoints([null, null], box, { zero: true }), [{ x: 10, y: null }, { x: 90, y: null }]);
  assert.deepEqual(linePoints([NaN, Infinity, 1], box, { zero: false }).map((p) => p.y), [null, null, 30]);
});

test('huge values stay finite and inside the box', () => {
  const huge = Number.MAX_VALUE;
  for (const domain of [undefined, [-huge, huge] as [number, number]]) {
    for (const p of linePoints([-huge, 0, huge], box, { zero: false, domain })) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && inside(p.x, p.y!), JSON.stringify(p));
    }
  }
});

test('margins larger than the box still give points inside it', () => {
  const tiny = { width: 10, height: 10, top: 20, right: 20, bottom: 20, left: 20 };
  for (const p of linePoints([1, 2], tiny, { zero: false })) assert.ok(p.x >= 0 && p.x <= 10 && p.y! >= 0 && p.y! <= 10);
});

test('the path starts again after a gap', () => {
  const points = [{ x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 3 }, { x: 4.123456, y: 4 }];
  assert.equal(linePath(points), 'M0 1L1 2M3 3L4.12 4');
  assert.equal(linePath([]), '');
  assert.equal(linePath([{ x: 0, y: null }]), '');
});

test('the nearest point by horizontal distance', () => {
  const points = [{ x: 10, y: 1 }, { x: 50, y: null }, { x: 90, y: 3 }];
  assert.deepEqual([-100, 29, 31, 70, 71, 500].map((x) => nearestIndex(x, points)), [0, 0, 1, 1, 2, 2]);
  assert.equal(nearestIndex(5, []), -1);
});

const bars = (rows: [number, number][], width = 320) =>
  stackedBars(rows, { ...box, width }, { gap: 2, maxWidth: 64 });

test('stacked bars share one scale, with a gap between the two parts', () => {
  assert.deepEqual(bars([[19, 19], [19, 0]]), [
    { x: 53, width: 64, lower: { y: 31, height: 19 }, upper: { y: 10, height: 19 } },
    { x: 203, width: 64, lower: { y: 31, height: 19 }, upper: { y: 31, height: 0 } },
  ]);
});

test('an upper part alone stands on the baseline, and negatives count as zero', () => {
  assert.deepEqual(bars([[0, 38]])[0].upper, { y: 12, height: 38 });
  assert.deepEqual(bars([[-5, 38]])[0].lower, { y: 50, height: 0 });
  assert.deepEqual(bars([[-5, 38]])[0].upper, { y: 12, height: 38 });
});

test('bars are finite and inside the box for any rows', () => {
  assert.deepEqual(bars([]), []);
  const cases: [number, number][][] = [
    [[0, 0]], [[Number.MAX_VALUE, Number.MAX_VALUE], [1, 1]], [[NaN, Infinity]], [[-1, -2]],
  ];
  for (const rows of cases) {
    for (const width of [320, 30, 0]) {
      for (const bar of bars(rows, width)) {
        for (const part of [bar.lower, bar.upper]) {
          const values = [bar.x, bar.width, part.y, part.height];
          assert.ok(values.every(Number.isFinite), JSON.stringify(bar));
          assert.ok(bar.x >= 0 && bar.width >= 0 && bar.x + bar.width <= width + 1e-9, JSON.stringify(bar));
          assert.ok(part.y >= 0 && part.height >= 0 && part.y + part.height <= box.height + 1e-9, JSON.stringify(bar));
        }
      }
    }
  }
});
