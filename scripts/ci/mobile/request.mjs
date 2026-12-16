// This runs from the default branch, before checking out the PR. Only read
// repository metadata here. The credentialed job verifies the pin again.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const commands = new Map([
  ['/run mobile smoke', 'phones'],
  ['/run mobile all', 'extended'],
]);

function checkedSha(sha) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('Expected a full commit SHA');
  }
  return sha;
}

export function resolveRequest({ name, event, sha, attempt, pinned }, read) {
  if (name === 'schedule') {
    return { sha: checkedSha(sha), suite: 'extended' };
  }

  let pr;
  let suite;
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
    const login = encodeURIComponent(comment.user.login);
    const { permission } = read(`collaborators/${login}/permission`);
    // GitHub maps maintain to write and triage to read on this endpoint.
    if (permission !== 'write' && permission !== 'admin') {
      throw new Error('Mobile commands require repository write access');
    }
    pr = issue.number;
  } else if (name === 'workflow_dispatch') {
    pr = event.inputs.pr;
    checkedSha(event.inputs.sha);
    suite = 'phones';
  } else {
    throw new Error('Unexpected mobile workflow event');
  }

  if (!/^[1-9][0-9]*$/.test(String(pr))) {
    throw new Error('Expected a pull request number');
  }
  const pull = read(`pulls/${pr}`);
  const head = checkedSha(pull.head?.sha);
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
      sha: env.GITHUB_SHA,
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
