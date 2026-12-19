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

test('a schedule is not a device request', () => {
  assert.throws(
    () => resolveRequest({ name: 'schedule', sha }, assert.fail),
    /Unexpected mobile workflow event/
  );
});

const repository = { full_name: 'cornerstonejs/cornerstone3D' };
function pullRequest(change = {}) {
  return {
    number: 42,
    state: 'open',
    head: { sha, repo: repository },
    ...change,
  };
}
function label(name = 'run mobile smoke', change = {}) {
  return {
    name: 'pull_request',
    event: {
      action: 'labeled',
      label: { name },
      sender: { login: 'maintainer', type: 'User' },
      pull_request: pullRequest(),
      repository,
      ...change,
    },
  };
}
function review(body = '/run mobile smoke', change = {}) {
  return {
    name: 'pull_request_review',
    event: {
      action: 'submitted',
      review: {
        body,
        author_association: 'MEMBER',
        user: { login: 'maintainer', type: 'User' },
      },
      pull_request: pullRequest(),
      repository,
      ...change,
    },
  };
}

test('a label or a review from a maintainer runs the suite it names on the head it saw', () => {
  for (const [request, suite] of [
    [label(), 'phones'],
    [label('run mobile all'), 'extended'],
    [review(), 'phones'],
    [review('/run mobile all'), 'extended'],
  ]) {
    // A push after the request does not change which commit the run tests.
    assert.deepEqual(resolveRequest(request, github({ head: newer })), {
      sha,
      suite,
    });
  }
  for (const association of ['OWNER', 'COLLABORATOR']) {
    const request = review();
    request.event.review.author_association = association;
    assert.equal(resolveRequest(request, github()).sha, sha);
  }
});

test('other labels, label removal, bots and other reviews start nothing before reading GitHub', () => {
  for (const request of [
    label('Tablet/Mobile'),
    label('run mobile'),
    label('run mobile smoke', { action: 'unlabeled' }),
    label('run mobile smoke', { sender: { login: 'bot', type: 'Bot' } }),
    review('/run mobile smoke\nplease'),
    review('LGTM'),
    review('/run mobile smoke', { action: 'edited' }),
    review('/run mobile smoke', { action: 'dismissed' }),
  ]) {
    assert.throws(() => resolveRequest(request, assert.fail), /mobile/);
  }
  for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE']) {
    const request = review();
    request.event.review.author_association = association;
    assert.throws(() => resolveRequest(request, assert.fail), /maintainer/);
  }
  const bot = review();
  bot.event.review.user = { login: 'bot', type: 'Bot' };
  assert.throws(() => resolveRequest(bot, assert.fail), /maintainer/);
});

test('a pull request from a fork or a closed one never reaches the devices', () => {
  const fork = {
    head: { sha, repo: { full_name: 'someone/cornerstone3D' } },
  };
  for (const make of [label, review]) {
    const request = make();
    request.event.pull_request = pullRequest(fork);
    assert.throws(() => resolveRequest(request, assert.fail), /from forks/);
    request.event.pull_request = pullRequest({ head: { sha } });
    assert.throws(() => resolveRequest(request, assert.fail), /from forks/);
    request.event.pull_request = pullRequest({ state: 'closed' });
    assert.throws(() => resolveRequest(request, assert.fail), /open pull/);
  }
});

test('a label or a review needs write access, checked again before the devices', () => {
  for (const make of [label, review]) {
    for (const pinned of [undefined, sha]) {
      for (const permission of ['read', 'none']) {
        assert.throws(
          () => resolveRequest({ ...make(), pinned }, github({ permission })),
          /write access/
        );
      }
    }
    // A rerun tests the same commit, which the event names.
    const rerun = { ...make(), attempt: '2', pinned: sha };
    assert.equal(resolveRequest(rerun, github({ head: newer })).sha, sha);
    assert.throws(
      () => resolveRequest(rerun, github({ state: 'closed' })),
      /PR closed/
    );
    assert.throws(
      () => resolveRequest({ ...rerun, pinned: newer }, github()),
      /request changed/
    );
  }
});
