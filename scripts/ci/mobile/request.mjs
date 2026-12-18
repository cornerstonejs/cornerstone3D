// This runs before the build and before any secret is available. Only read
// repository metadata here. The credentialed job verifies the request again.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const commands = new Map([
  ['/run mobile smoke', 'phones'],
  ['/run mobile all', 'extended'],
]);
// A label on the pull request. The run removes it so that it can be added
// again for the next run.
const labels = new Map([
  ['run mobile smoke', 'phones'],
  ['run mobile all', 'extended'],
]);
// Anyone can submit a review on a public repository. Only these authors can
// start a run, and they still need write access.
const reviewers = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

function checkedSha(sha) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('Expected a full commit SHA');
  }
  return sha;
}

// A label or a review runs this workflow from the pull request itself, and
// names its head commit. Secrets are never given to a fork's pull request,
// so refuse one before anything else.
function pullRequestEvent(event) {
  const pull = event.pull_request;
  if (pull?.state !== 'open') {
    throw new Error('Expected a mobile request on an open pull request');
  }
  if (
    !event.repository?.full_name ||
    pull.head?.repo?.full_name !== event.repository.full_name
  ) {
    throw new Error(
      'Mobile runs are not available for pull requests from forks'
    );
  }
  return { pr: pull.number, head: checkedSha(pull.head.sha) };
}

export function resolveRequest({ name, event, attempt, pinned }, read) {
  let pr;
  let suite;
  let login;
  let head;
  if (name === 'issue_comment') {
    const { action, issue, comment } = event;
    suite = commands.get(comment?.body);
    if (
      action !== 'created' ||
      !issue?.pull_request ||
      issue.state !== 'open' ||
      comment?.user?.type !== 'User' ||
      !comment.user.login ||
      !suite
    ) {
      throw new Error('Expected a mobile command on an open pull request');
    }
    // Re-running the entire workflow must not bind an old comment to a new push.
    if (!pinned && Number(attempt) > 1) {
      throw new Error(
        'Post a new mobile command to select the current PR head'
      );
    }
    login = comment.user.login;
    pr = issue.number;
  } else if (name === 'pull_request') {
    const { action, label, sender } = event;
    suite = labels.get(label?.name);
    if (
      action !== 'labeled' ||
      !suite ||
      sender?.type !== 'User' ||
      !sender.login
    ) {
      throw new Error('Expected a mobile label added by a user');
    }
    login = sender.login;
    ({ pr, head } = pullRequestEvent(event));
  } else if (name === 'pull_request_review') {
    const { action, review } = event;
    suite = commands.get(review?.body);
    if (
      action !== 'submitted' ||
      !suite ||
      review.user?.type !== 'User' ||
      !review.user.login ||
      !reviewers.has(review.author_association)
    ) {
      throw new Error('Expected a mobile command in a maintainer review');
    }
    login = review.user.login;
    ({ pr, head } = pullRequestEvent(event));
  } else if (name === 'workflow_dispatch') {
    pr = event.inputs.pr;
    checkedSha(event.inputs.sha);
    suite = 'phones';
  } else {
    throw new Error('Unexpected mobile workflow event');
  }

  if (login) {
    const { permission } = read(
      `collaborators/${encodeURIComponent(login)}/permission`
    );
    // GitHub maps maintain to write and triage to read on this endpoint.
    if (permission !== 'write' && permission !== 'admin') {
      throw new Error('Mobile commands require repository write access');
    }
  }
  if (!/^[1-9][0-9]*$/.test(String(pr))) {
    throw new Error('Expected a pull request number');
  }
  const pull = read(`pulls/${pr}`);
  if (head) {
    // The event names the commit. A later push does not change what this
    // run tests, so only an open pull request is required here.
    if (
      pull.state !== 'open' ||
      (pinned !== undefined && checkedSha(pinned) !== head)
    ) {
      throw new Error('PR closed or the request changed. Request a new run.');
    }
    return { sha: head, suite };
  }
  head = checkedSha(pull.head?.sha);
  if (
    pull.state !== 'open' ||
    (name === 'workflow_dispatch' && event.inputs.sha !== head) ||
    (pinned !== undefined && checkedSha(pinned) !== head)
  ) {
    throw new Error(
      'PR closed or head changed. Review the new revision first.'
    );
  }
  return { sha: head, suite };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const confirm = process.argv[2] === '--confirm';
  const { sha, suite } = resolveRequest(
    {
      name: env.GITHUB_EVENT_NAME,
      event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
      attempt: env.GITHUB_RUN_ATTEMPT,
      pinned: confirm ? checkedSha(env.PINNED_SHA) : undefined,
    },
    (path) =>
      JSON.parse(
        execFileSync('gh', ['api', `repos/${env.GITHUB_REPOSITORY}/${path}`], {
          encoding: 'utf8',
        })
      )
  );
  if (!confirm) {
    appendFileSync(env.GITHUB_OUTPUT, `sha=${sha}\nsuite=${suite}\n`);
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `BrowserStack **${suite}** on \`${sha}\`\n`
    );
  }
  console.log(`Verified ${suite} request at ${sha}`);
}
