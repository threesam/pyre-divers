import { signupTracker, subscribeFlow } from '../src/lib/subscribe.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';

for (const from of ['home', 'episode']) {
  test(`${from} counts one start, corrections and each actual attempt`, async (t) => {
    const events = [];
    globalThis.window = { umami: { track: (...args) => events.push(args) } };
    t.after(() => {
      delete globalThis.window;
    });
    const tracker = signupTracker(from);
    const post = t.mock.fn(() => Promise.resolve({ ok: true }));
    const submit = async (email, send = post) => {
      const result = await subscribeFlow(email, send, tracker);
      tracker.outcome(result.state);
      return result.state;
    };

    assert.equal(await submit('  '), 'invalid');
    tracker.edit();
    tracker.edit();
    assert.equal(await submit('private@'), 'invalid');
    assert.equal(await submit(`${'a'.repeat(250)}@x.com`), 'invalid');
    assert.equal(post.mock.callCount(), 0);

    const email = 'reader@example.com';
    assert.equal(
      await submit(email, () => Promise.resolve({ ok: false })),
      'failed',
    );
    tracker.edit();
    assert.equal(await submit(email), 'joined');
    assert.equal(post.mock.callCount(), 1);
    assert.deepEqual(events, [
      ['seat-invalid', { from, field: 'email', reason: 'required' }],
      ['seat-started', { from }],
      ['seat-invalid', { from, field: 'email', reason: 'format' }],
      ['seat-invalid', { from, field: 'email', reason: 'length' }],
      ['seat-valid-submit', { from }],
      ['seat-failed', { from }],
      ['seat-valid-submit', { from }],
      ['seat-joined', { from }],
    ]);
  });
}

test('an unavailable or broken tracker cannot block signup', async (t) => {
  globalThis.window = {};
  t.after(() => {
    delete globalThis.window;
  });
  const tracker = signupTracker('home');
  tracker.edit();
  const events = [];
  globalThis.window.umami = { track: (name) => events.push(name) };
  tracker.edit();
  signupTracker('home').edit();
  assert.deepEqual(events, ['seat-started', 'seat-started']);
  globalThis.window.umami.track = () => {
    throw new Error('unavailable');
  };
  const result = await subscribeFlow(
    'reader@example.com',
    () => Promise.resolve({ ok: true }),
    tracker,
  );
  assert.equal(result.state, 'joined');
  tracker.outcome(result.state);
});
