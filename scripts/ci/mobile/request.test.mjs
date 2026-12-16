import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveRequest } from './request.mjs';

const sha = 'a'.repeat(40);
const newer = 'b'.repeat(40);

function command(body = '/run mobile smoke') {
  return {
    name: 'issue_comment',
    event: {
      action: 'created',
      issue: { number: 42, state: 'open', pull_request: {} },
      comment: { body, user: { login: 'maintainer', type: 'User' } },
    },
  };
}

function github({ permission = 'write', state = 'open', head = sha } = {}) {
  return (path) => {
    if (path === 'collaborators/maintainer/permission') return { permission };
    assert.equal(path, 'pulls/42');
    return { state, head: { sha: head } };
  };
}

test('an authorized PR comment pins the head for the requested device suite', () => {
  assert.deepEqual(resolveRequest(command(), github()), {
    sha,
    suite: 'phones',
  });
  assert.deepEqual(
    resolveRequest(command('/run mobile all'), github({ permission: 'admin' })),
    { sha, suite: 'extended' }
  );
});

test('a comment selects the latest head at lookup and pins it through approval', () => {
  const request = { ...command(), sha };
  const { sha: pinned } = resolveRequest(request, github({ head: newer }));
  assert.equal(pinned, newer);
  assert.throws(
    () => resolveRequest({ ...request, pinned }, github({ head: sha })),
    /head changed/
  );
});

test('require an explicit suite separated by a space', () => {
  for (const body of [
    '/run mobile',
    '/run mobile-smoke',
    '/run mobile-all',
    '/run mobile --all',
  ]) {
    assert.throws(
      () => resolveRequest(command(body), assert.fail),
      /mobile command/
    );
  }
});

test('ignore edits, issues, closed PRs, bots and extra text before querying GitHub', () => {
  for (const change of [
    { action: 'edited' },
    { issue: { number: 42, state: 'open' } },
    { issue: { number: 42, state: 'closed', pull_request: {} } },
    {
      comment: {
        body: '/run mobile smoke',
        user: { login: 'bot', type: 'Bot' },
      },
    },
    { comment: command('/run mobile smoke\nmore').event.comment },
    { comment: command('/run mobile other').event.comment },
  ]) {
    const request = command();
    Object.assign(request.event, change);
    assert.throws(() => resolveRequest(request, assert.fail), /mobile command/);
  }
});

test('check write access both before the build and after approval', () => {
  for (const pinned of [undefined, sha]) {
    for (const permission of ['read', 'none']) {
      assert.throws(
        () => resolveRequest({ ...command(), pinned }, github({ permission })),
        /write access/
      );
    }
  }
});

test('a command cannot select another revision on a workflow rerun or during approval', () => {
  const request = { ...command(), attempt: '2' };
  assert.throws(
    () => resolveRequest(request, assert.fail),
    /new mobile command/
  );
  request.pinned = sha;
  assert.equal(resolveRequest(request, github()).sha, sha);
  for (const change of [
    { state: 'closed' },
    { head: newer },
    { head: 'short' },
  ]) {
    assert.throws(
      () => resolveRequest(request, github(change)),
      /head changed|full commit/
    );
  }
});

test('manual runs require a matching full reviewed SHA and a numeric PR', () => {
  const manual = (pr, sha) => ({
    name: 'workflow_dispatch',
    event: { inputs: { pr, sha } },
  });
  const request = manual('42', sha);
  assert.deepEqual(resolveRequest(request, github()), { sha, suite: 'phones' });
  assert.throws(
    () => resolveRequest(request, github({ head: newer })),
    /head changed/
  );
  assert.throws(
    () => resolveRequest(manual('42', 'short'), assert.fail),
    /full commit/
  );
  assert.throws(
    () => resolveRequest(manual('42/files', sha), assert.fail),
    /request number/
  );
});

test('weekly runs use the default branch commit and the extended suite', () => {
  assert.deepEqual(resolveRequest({ name: 'schedule', sha }, assert.fail), {
    sha,
    suite: 'extended',
  });
});
