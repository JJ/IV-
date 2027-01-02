const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const {
  checkExternalPr,
  parsePrTarget,
  isBotActor,
  analyzeThreads,
  analyzeReviews
} = require('../lib/check-external-pr.js');

function makeCore() {
  return {
    info: mock.fn(),
    warning: mock.fn(),
    setFailed: mock.fn(),
    setOutput: mock.fn(),
    summary: {
      addRaw: mock.fn(() => ({
        write: mock.fn(async () => {})
      }))
    }
  };
}

function makePullRequest(overrides = {}) {
  return {
    url: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    title: 'Add feature',
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    author: { login: 'Javiride22', __typename: 'User' },
    reviewRequests: { nodes: [] },
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    ...overrides
  };
}

function makeGithub(prOrHandler) {
  const graphql = mock.fn(async (query, variables) => {
    if (typeof prOrHandler === 'function') {
      return prOrHandler(query, variables);
    }
    return { repository: { pullRequest: prOrHandler } };
  });
  return { graphql };
}

test('parsePrTarget parses GitHub PR URLs (including subpaths), shorthand, and discrete inputs', () => {
  assert.deepEqual(
    parsePrTarget({ prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38' }),
    { owner: 'Javiride22', repo: 'OptimaBuild', pullNumber: 38 }
  );

  assert.deepEqual(
    parsePrTarget({ prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38/files#diff-1' }),
    { owner: 'Javiride22', repo: 'OptimaBuild', pullNumber: 38 }
  );

  assert.deepEqual(
    parsePrTarget({ prUrl: 'Javiride22/OptimaBuild#38' }),
    { owner: 'Javiride22', repo: 'OptimaBuild', pullNumber: 38 }
  );

  assert.deepEqual(
    parsePrTarget({ owner: 'Javiride22', repo: 'OptimaBuild', pullNumber: '38' }),
    { owner: 'Javiride22', repo: 'OptimaBuild', pullNumber: 38 }
  );

  assert.throws(() => parsePrTarget({ prUrl: 'https://example.com/not-a-pr' }));
  assert.throws(() => parsePrTarget({ owner: 'only-owner' }));
});

test('isBotActor detects GraphQL Bot typename and [bot] suffix', () => {
  assert.equal(isBotActor({ login: 'github-actions', __typename: 'Bot' }), true);
  assert.equal(isBotActor({ login: 'dependabot[bot]', __typename: 'User' }), true);
  assert.equal(isBotActor({ login: 'JJ', __typename: 'User' }), false);
  assert.equal(isBotActor(null), false);
});

test('checkExternalPr passes when mergeable, threads resolved+outdated, and approved', async () => {
  const core = makeCore();
  const github = makeGithub(
    makePullRequest({
      reviewThreads: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 't1',
            isResolved: true,
            isOutdated: true,
            path: 'src/app.js',
            line: null,
            originalLine: 12,
            comments: {
              nodes: [
                { author: { login: 'revisor1', __typename: 'User' }, body: 'Fix this' }
              ]
            }
          },
          {
            // Hilo puramente de bot sin resolver: debe ignorarse
            id: 't2',
            isResolved: false,
            isOutdated: false,
            path: 'src/app.js',
            line: 5,
            originalLine: 5,
            comments: {
              nodes: [
                { author: { login: 'copilot-pull-request-reviewer', __typename: 'Bot' }, body: 'Nit' }
              ]
            }
          }
        ]
      },
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r1',
            state: 'APPROVED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github,
    core,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.equal(core.setFailed.mock.callCount(), 0);
  assert.equal(core.warning.mock.callCount(), 0);
  assert.equal(core.summary.addRaw.mock.callCount(), 1);
  assert.ok(
    core.setOutput.mock.calls.some(
      (c) => c.arguments[0] === 'passed' && c.arguments[1] === 'true'
    )
  );
});

test('checkExternalPr fails on unresolved thread and resolved-but-not-outdated thread', async () => {
  const core = makeCore();
  const github = makeGithub(
    makePullRequest({
      reviewThreads: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 't1',
            isResolved: false,
            isOutdated: false,
            path: 'README.md',
            line: 10,
            originalLine: 10,
            comments: {
              nodes: [
                { author: { login: 'revisor1', __typename: 'User' }, body: 'Unresolved' }
              ]
            }
          },
          {
            id: 't2',
            isResolved: true,
            isOutdated: false,
            path: 'src/index.js',
            line: 25,
            originalLine: 25,
            comments: {
              nodes: [
                { author: { login: 'revisor2', __typename: 'User' }, body: 'Resolved without edit' }
              ]
            }
          }
        ]
      },
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r1',
            state: 'APPROVED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github,
    core,
    owner: 'Javiride22',
    repo: 'OptimaBuild',
    pullNumber: 38,
    sleep: async () => {}
  });

  assert.equal(core.setFailed.mock.callCount(), 1);
  const failedMsg = core.setFailed.mock.calls[0].arguments[0];
  assert.match(failedMsg, /1 comentario\(s\) sin resolver/);
  assert.match(failedMsg, /README\.md:10/);
  assert.match(failedMsg, /1 comentario\(s\) marcados como resueltos sin haber cambiado la línea/);
  assert.match(failedMsg, /src\/index\.js:25/);
});

test('checkExternalPr fails when PR cannot be merged (CONFLICTING/DIRTY)', async () => {
  const core = makeCore();
  const github = makeGithub(
    makePullRequest({
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r1',
            state: 'APPROVED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github,
    core,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.equal(core.setFailed.mock.callCount(), 1);
  assert.match(core.setFailed.mock.calls[0].arguments[0], /no se puede fusionar/i);
});

test('checkExternalPr retries when mergeable is UNKNOWN and resolves to MERGEABLE', async () => {
  const core = makeCore();
  let calls = 0;
  const github = makeGithub((query) => {
    calls += 1;
    if (calls === 1) {
      return {
        repository: {
          pullRequest: makePullRequest({
            mergeable: 'UNKNOWN',
            mergeStateStatus: 'UNKNOWN',
            reviews: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: 'r1',
                  state: 'APPROVED',
                  submittedAt: '2026-10-01T10:00:00Z',
                  author: { login: 'revisor1', __typename: 'User' }
                }
              ]
            }
          })
        }
      };
    }
    return {
      repository: {
        pullRequest: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }
      }
    };
  });

  await checkExternalPr({
    github,
    core,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.equal(calls, 2);
  assert.equal(core.setFailed.mock.callCount(), 0);
  assert.equal(core.warning.mock.callCount(), 0);
});

test('checkExternalPr warns (does not fail) when there are no reviewers at all, ignoring PR author and bots', async () => {
  const core = makeCore();
  const github = makeGithub(
    makePullRequest({
      reviewRequests: {
        nodes: [{ requestedReviewer: { __typename: 'Bot', login: 'copilot' } }]
      },
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r-author',
            state: 'COMMENTED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'Javiride22', __typename: 'User' }
          },
          {
            id: 'r-bot',
            state: 'COMMENTED',
            submittedAt: '2026-10-01T10:05:00Z',
            author: { login: 'github-actions[bot]', __typename: 'Bot' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github,
    core,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.equal(core.setFailed.mock.callCount(), 0);
  assert.equal(core.warning.mock.callCount(), 1);
  assert.match(core.warning.mock.calls[0].arguments[0], /No hay revisores/);
});

test('checkExternalPr fails if reviewers exist but there is no approval', async () => {
  const core = makeCore();
  const github = makeGithub(
    makePullRequest({
      reviewRequests: {
        nodes: [{ requestedReviewer: { __typename: 'User', login: 'peer1' } }]
      }
    })
  );

  await checkExternalPr({
    github,
    core,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.equal(core.setFailed.mock.callCount(), 1);
  assert.match(core.setFailed.mock.calls[0].arguments[0], /no existe ninguna aprobación/i);
});

test('checkExternalPr fails on outstanding changes_requested by non-JJ, ignores JJ changes_requested and superseded reviews', async () => {
  // Caso 1: revisor1 pidió cambios pero luego aprobó; JJ tiene changes_requested -> PASA
  const corePass = makeCore();
  const githubPass = makeGithub(
    makePullRequest({
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r1',
            state: 'CHANGES_REQUESTED',
            submittedAt: '2026-10-01T09:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          },
          {
            id: 'r2',
            state: 'APPROVED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          },
          {
            id: 'r3',
            state: 'COMMENTED',
            submittedAt: '2026-10-01T10:30:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          },
          {
            id: 'r4',
            state: 'CHANGES_REQUESTED',
            submittedAt: '2026-10-01T11:00:00Z',
            author: { login: 'JJ', __typename: 'User' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github: githubPass,
    core: corePass,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });
  assert.equal(corePass.setFailed.mock.callCount(), 0);

  // Caso 2: revisor2 tiene changes_requested pendiente aunque revisor1 haya aprobado -> FALLA
  const coreFail = makeCore();
  const githubFail = makeGithub(
    makePullRequest({
      reviews: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'r1',
            state: 'APPROVED',
            submittedAt: '2026-10-01T10:00:00Z',
            author: { login: 'revisor1', __typename: 'User' }
          },
          {
            id: 'r2',
            state: 'CHANGES_REQUESTED',
            submittedAt: '2026-10-01T10:30:00Z',
            author: { login: 'revisor2', __typename: 'User' }
          },
          {
            id: 'r3',
            state: 'COMMENTED',
            submittedAt: '2026-10-01T10:45:00Z',
            author: { login: 'revisor2', __typename: 'User' }
          }
        ]
      }
    })
  );

  await checkExternalPr({
    github: githubFail,
    core: coreFail,
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });
  assert.equal(coreFail.setFailed.mock.callCount(), 1);
  assert.match(coreFail.setFailed.mock.calls[0].arguments[0], /revisor2/);
});

test('analyzeThreads keeps mixed bot+human threads and analyzeReviews handles DISMISSED state', () => {
  const threads = analyzeThreads([
    {
      id: 'mixed',
      isResolved: false,
      isOutdated: false,
      path: 'a.js',
      line: 1,
      comments: {
        nodes: [
          { author: { login: 'bot[bot]', __typename: 'Bot' } },
          { author: { login: 'human', __typename: 'User' } }
        ]
      }
    }
  ]);
  assert.equal(threads.unresolvedThreads.length, 1);

  const reviewAnalysis = analyzeReviews({
    prAuthorLogin: 'author',
    reviews: [
      {
        state: 'CHANGES_REQUESTED',
        submittedAt: '2026-10-01T09:00:00Z',
        author: { login: 'revisor1', __typename: 'User' }
      },
      {
        state: 'DISMISSED',
        submittedAt: '2026-10-01T10:00:00Z',
        author: { login: 'revisor1', __typename: 'User' }
      }
    ]
  });
  assert.equal(reviewAnalysis.changesRequestedByOthers.length, 0);
  assert.equal(reviewAnalysis.approvals.length, 0);
  assert.equal(reviewAnalysis.hasAnyReviewers, true);
});

test('analyzeThreads flags resolved threads marked outdated whose line has only moved (#212)', () => {
  const comments = { nodes: [{ author: { login: 'revisor1', __typename: 'User' } }] };
  const { resolvedNotOutdatedThreads } = analyzeThreads([
    { id: 'moved', isResolved: true, isOutdated: true, path: 'a.md', line: 7, originalLine: 13, comments },
    { id: 'changed', isResolved: true, isOutdated: true, path: 'a.md', line: null, originalLine: 27, comments }
  ]);
  assert.deepEqual(resolvedNotOutdatedThreads.map((t) => t.id), ['moved']);
});

test('analyzeThreads accepts resolved file-level comments once outdated (file removed from the PR)', () => {
  const thread = {
    isResolved: true,
    path: '.github/workflows/a.yml',
    line: 1,
    originalLine: 1,
    subjectType: 'FILE',
    comments: { nodes: [{ author: { login: 'revisor1', __typename: 'User' } }] }
  };
  const { resolvedNotOutdatedThreads } = analyzeThreads([
    { ...thread, id: 'removed', isOutdated: true },
    { ...thread, id: 'untouched', isOutdated: false }
  ]);
  assert.deepEqual(resolvedNotOutdatedThreads.map((t) => t.id), ['untouched']);
});

test('checkExternalPr accepts resolved line comments on files no longer changed by the PR', async () => {
  const thread = (path) => ({
    isResolved: true,
    isOutdated: true,
    path,
    line: 1,
    originalLine: 1,
    subjectType: 'LINE',
    comments: { nodes: [{ author: { login: 'JJ', __typename: 'User' } }] }
  });
  const github = makeGithub((query, variables) => ({
    repository: {
      pullRequest: variables.cursor
        ? { files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ path: 'b.md' }] } }
        : makePullRequest({
            files: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [{ path: 'a.md' }] },
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [thread('moved-to-base.yml'), thread('a.md'), thread('b.md')]
            }
          })
    }
  }));

  const { threadAnalysis } = await checkExternalPr({
    github,
    core: makeCore(),
    prUrl: 'https://github.com/Javiride22/OptimaBuild/pull/38',
    sleep: async () => {}
  });

  assert.deepEqual(threadAnalysis.resolvedNotOutdatedThreads.map((t) => t.path), ['a.md', 'b.md']);
});
