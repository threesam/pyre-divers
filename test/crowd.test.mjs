import { dress, fieldSize, mulberry32 } from '../src/lib/crowd.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the worker and canvas keep the original spiral framing across rotation', () => {
  assert.equal(fieldSize(720, 1440), 1127);
  assert.equal(fieldSize(1440, 720), 1127);
  assert.equal(fieldSize(1024, 1024), 738);
});

test('moving the swarm preserves the first pose and the seeded draw order', () => {
  const rand = mulberry32(777);
  const body = dress({ lane: 0, phi: 0 }, rand);
  assert.equal(body.off.toFixed(6), '-0.011310');
  assert.equal(body.aLx.toFixed(6), '-0.418778');
  assert.equal(body.lRy.toFixed(6), '0.885732');
  assert.equal(rand(), 0.13781153480522335);
});
