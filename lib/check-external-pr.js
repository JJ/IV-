const { all_good, sorry } = require('./mensajes.js');

const PR_URL_REGEX = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_SHORTHAND_REGEX = /^([^/\s]+)\/([^/\s#]+)#(\d+)$/;

const PR_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      url
      title
      state
      mergeable
      mergeStateStatus
      author {
        login
        __typename
      }
      files(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          path
        }
      }
      reviewRequests(first: 100) {
        nodes {
          requestedReviewer {
            __typename
            ... on User {
              login
            }
            ... on Team {
              name
              slug
            }
          }
        }
      }
      reviewThreads(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          subjectType
          comments(first: 100) {
            nodes {
              author {
                login
                __typename
              }
              body
              url
              createdAt
            }
          }
        }
      }
      reviews(first: 100) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          state
          submittedAt
          url
          author {
            login
            __typename
          }
        }
      }
    }
  }
}`;

const MORE_THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          subjectType
          comments(first: 100) {
            nodes {
              author {
                login
                __typename
              }
              body
              url
              createdAt
            }
          }
        }
      }
    }
  }
}`;

const MORE_REVIEWS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          state
          submittedAt
          url
          author {
            login
            __typename
          }
        }
      }
    }
  }
}`;

const MORE_FILES_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      files(first: 100, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          path
        }
      }
    }
  }
}`;

const MERGEABILITY_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      mergeable
      mergeStateStatus
    }
  }
}`;

/**
 * Parsea la referencia al PR externo desde una URL de GitHub, shorthand owner/repo#num,
 * o parámetros separados owner, repo y pullNumber.
 */
function parsePrTarget({ prUrl, owner, repo, pullNumber } = {}) {
  const trimmedUrl = typeof prUrl === 'string' ? prUrl.trim() : '';
  if (trimmedUrl) {
    const match = trimmedUrl.match(PR_URL_REGEX) || trimmedUrl.match(PR_SHORTHAND_REGEX);
    if (!match) {
      throw new Error(
        `URL o referencia de Pull Request no válida: "${trimmedUrl}". Usa el formato https://github.com/owner/repo/pull/123`
      );
    }
    return {
      owner: match[1],
      repo: match[2],
      pullNumber: Number.parseInt(match[3], 10)
    };
  }

  const cleanOwner = typeof owner === 'string' ? owner.trim() : '';
  const cleanRepo = typeof repo === 'string' ? repo.trim() : '';
  const parsedNumber = Number.parseInt(String(pullNumber ?? '').trim(), 10);

  if (!cleanOwner || !cleanRepo || !Number.isInteger(parsedNumber) || parsedNumber <= 0) {
    throw new Error(
      'Debes indicar pr_url o la combinación válida de owner, repo y pull_number.'
    );
  }

  return {
    owner: cleanOwner,
    repo: cleanRepo,
    pullNumber: parsedNumber
  };
}

/**
 * Determina si un actor de GraphQL corresponde a una cuenta bot.
 */
function isBotActor(actor) {
  if (!actor) return false;
  if (actor.__typename === 'Bot') return true;
  const login = (actor.login || '').toLowerCase();
  return login.endsWith('[bot]');
}

/**
 * Recoge todas las páginas de una conexión GraphQL paginada.
 */
async function collectRemainingPages(github, query, variables, connection, extractConnection) {
  const nodes = [...(connection?.nodes || [])];
  let pageInfo = connection?.pageInfo;

  while (pageInfo?.hasNextPage && pageInfo?.endCursor) {
    const nextData = await github.graphql(query, {
      ...variables,
      cursor: pageInfo.endCursor
    });
    const nextConnection = extractConnection(nextData);
    nodes.push(...(nextConnection?.nodes || []));
    pageInfo = nextConnection?.pageInfo;
  }

  return nodes;
}

/**
 * Obtiene los datos completos del Pull Request externo mediante GraphQL,
 * reintentando brevemente si mergeable está en estado UNKNOWN.
 */
async function fetchPullRequestData({
  github,
  owner,
  repo,
  pullNumber,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxMergeableRetries = 3,
  retryDelayMs = 2000
}) {
  const variables = { owner, repo, number: pullNumber };
  const data = await github.graphql(PR_QUERY, variables);
  const pr = data?.repository?.pullRequest;

  if (!pr) {
    throw new Error(`No se encontró el Pull Request ${owner}/${repo}#${pullNumber}.`);
  }

  let attempt = 0;
  while (pr.state === 'OPEN' && pr.mergeable === 'UNKNOWN' && attempt < maxMergeableRetries) {
    attempt += 1;
    await sleep(retryDelayMs);
    const refreshed = await github.graphql(MERGEABILITY_QUERY, variables);
    const refreshedPr = refreshed?.repository?.pullRequest;
    if (!refreshedPr) break;
    pr.mergeable = refreshedPr.mergeable;
    pr.mergeStateStatus = refreshedPr.mergeStateStatus;
  }

  const threads = await collectRemainingPages(
    github,
    MORE_THREADS_QUERY,
    variables,
    pr.reviewThreads,
    (d) => d?.repository?.pullRequest?.reviewThreads
  );

  const reviews = await collectRemainingPages(
    github,
    MORE_REVIEWS_QUERY,
    variables,
    pr.reviews,
    (d) => d?.repository?.pullRequest?.reviews
  );

  const files = await collectRemainingPages(
    github,
    MORE_FILES_QUERY,
    variables,
    pr.files,
    (d) => d?.repository?.pullRequest?.files
  );

  return {
    ...pr,
    changedPaths: pr.files ? files.map((file) => file.path) : null,
    reviewRequests: pr.reviewRequests?.nodes || [],
    reviewThreads: threads,
    reviews
  };
}

function formatThreadLocation(thread) {
  const comments = thread.comments?.nodes || [];
  const firstHuman = comments.find((c) => !isBotActor(c.author)) || comments[0];
  const line = thread.line || thread.originalLine || '?';
  const author = firstHuman?.author?.login || 'desconocido';
  const url = firstHuman?.url ? ` (${firstHuman.url})` : '';
  return `${thread.path || '<sin archivo>'}:${line} [@${author}]${url}`;
}

/**
 * Indica si la línea comentada sigue igual en la versión actual del PR.
 * isOutdated no basta: GitHub también lo activa cuando solo cambia el código de alrededor.
 * En ese caso "line" conserva la posición actual de la línea; si la línea se ha
 * modificado o eliminado, es null.
 * Los comentarios a un fichero completo (subjectType FILE) no tienen línea, pero GitHub
 * devuelve siempre line: 1, aunque el fichero ya no esté en el PR; ahí solo vale isOutdated.
 * Si el fichero ya no está entre los cambiados por el PR (por ejemplo, porque ha pasado a la
 * rama base), "line" también conserva su valor, pero el comentario ya no aparece en
 * "Files changed". changedPaths es null si no se conoce la lista de ficheros.
 */
function isCommentedLineUnchanged(thread, changedPaths) {
  if (!thread.isOutdated) return true;
  if (changedPaths && !changedPaths.includes(thread.path)) return false;
  return thread.subjectType !== 'FILE' && Number.isInteger(thread.line);
}

/**
 * Analiza hilos de revisión en "Files changed" excluyendo hilos puramente de bots.
 * Falla si hay hilos sin resolver o hilos marcados como resueltos sin haber cambiado la línea.
 */
function analyzeThreads(threads = [], changedPaths = null) {
  const humanThreads = threads.filter((thread) => {
    const comments = thread.comments?.nodes || [];
    if (comments.length === 0) return true;
    return !comments.every((comment) => isBotActor(comment.author));
  });

  const unresolvedThreads = humanThreads.filter((thread) => !thread.isResolved);
  const resolvedNotOutdatedThreads = humanThreads.filter(
    (thread) => thread.isResolved && isCommentedLineUnchanged(thread, changedPaths)
  );

  return {
    totalHumanThreads: humanThreads.length,
    unresolvedThreads,
    resolvedNotOutdatedThreads
  };
}

/**
 * Analiza revisores solicitados y revisiones enviadas ignorando bots y al propio autor.
 * Evalúa aprobaciones y "changes requested" vigentes de revisores distintos de JJ.
 */
function analyzeReviews({
  prAuthorLogin,
  reviewRequests = [],
  reviews = [],
  excludedReviewer = 'jj'
}) {
  const prAuthorLower = (prAuthorLogin || '').toLowerCase();
  const excludedLower = excludedReviewer.toLowerCase();

  const requestedReviewers = [];
  for (const request of reviewRequests) {
    const reviewer = request?.requestedReviewer;
    if (!reviewer || isBotActor(reviewer)) continue;
    if (reviewer.__typename === 'User') {
      const login = reviewer.login || '';
      if (!login || login.toLowerCase() === prAuthorLower) continue;
      requestedReviewers.push(login);
    } else if (reviewer.__typename === 'Team') {
      requestedReviewers.push(`team:${reviewer.slug || reviewer.name}`);
    }
  }

  const submittedReviews = reviews
    .filter((review) => {
      if (!review || review.state === 'PENDING') return false;
      if (isBotActor(review.author)) return false;
      const login = (review.author?.login || '').toLowerCase();
      return login !== '' && login !== prAuthorLower;
    })
    .sort((a, b) => {
      const tA = a.submittedAt ? Date.parse(a.submittedAt) : 0;
      const tB = b.submittedAt ? Date.parse(b.submittedAt) : 0;
      return tA - tB;
    });

  const submittedReviewers = new Set();
  const latestDecisionByReviewer = new Map();

  for (const review of submittedReviews) {
    const login = review.author.login;
    const key = login.toLowerCase();
    submittedReviewers.add(login);

    // Solo las revisiones con veredicto cambian el estado vigente; COMMENTED no lo anula.
    if (
      review.state === 'APPROVED' ||
      review.state === 'CHANGES_REQUESTED' ||
      review.state === 'DISMISSED'
    ) {
      latestDecisionByReviewer.set(key, {
        author: login,
        state: review.state,
        url: review.url || '',
        submittedAt: review.submittedAt || ''
      });
    }
  }

  const latestDecisions = Array.from(latestDecisionByReviewer.values());
  const approvals = latestDecisions.filter((d) => d.state === 'APPROVED');
  const changesRequestedByOthers = latestDecisions.filter(
    (d) => d.state === 'CHANGES_REQUESTED' && d.author.toLowerCase() !== excludedLower
  );
  const changesRequestedByExcluded = latestDecisions.filter(
    (d) => d.state === 'CHANGES_REQUESTED' && d.author.toLowerCase() === excludedLower
  );

  return {
    requestedReviewers,
    submittedReviewers: Array.from(submittedReviewers),
    hasAnyReviewers: requestedReviewers.length > 0 || submittedReviewers.size > 0,
    approvals,
    changesRequestedByOthers,
    changesRequestedByExcluded
  };
}

/**
 * Evalúa las reglas de negocio sobre mergeabilidad, comentarios y revisiones.
 */
function evaluatePullRequest({ pr, threadAnalysis, reviewAnalysis }) {
  const failures = [];
  const warnings = [];
  const okNotes = [];

  if (pr.state && pr.state !== 'OPEN') {
    warnings.push(`El Pull Request no está abierto (estado actual: ${pr.state}).`);
  }

  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') {
    failures.push(
      `El PR no se puede fusionar (mergeable: ${pr.mergeable}, mergeStateStatus: ${pr.mergeStateStatus}).`
    );
  } else if (pr.mergeable === 'UNKNOWN') {
    if (!pr.state || pr.state === 'OPEN') {
      warnings.push(
        `No se pudo determinar si el PR se puede fusionar (mergeable: UNKNOWN, mergeStateStatus: ${pr.mergeStateStatus}).`
      );
    }
  } else {
    okNotes.push(
      `El PR se puede fusionar (mergeable: ${pr.mergeable}, mergeStateStatus: ${pr.mergeStateStatus}).`
    );
  }

  if (threadAnalysis.unresolvedThreads.length > 0) {
    const details = threadAnalysis.unresolvedThreads.map(formatThreadLocation).join('; ');
    failures.push(
      `Hay ${threadAnalysis.unresolvedThreads.length} comentario(s) sin resolver en "Files changed": ${details}.`
    );
  }

  if (threadAnalysis.resolvedNotOutdatedThreads.length > 0) {
    const details = threadAnalysis.resolvedNotOutdatedThreads
      .map(formatThreadLocation)
      .join('; ');
    failures.push(
      `Hay ${threadAnalysis.resolvedNotOutdatedThreads.length} comentario(s) marcados como resueltos sin haber cambiado la línea: ${details}. Siguen apareciendo en "Files changed": aunque los hayas atendido en otro sitio, hay que modificar o eliminar la línea comentada para que desaparezcan.`
    );
  }

  if (
    threadAnalysis.unresolvedThreads.length === 0 &&
    threadAnalysis.resolvedNotOutdatedThreads.length === 0
  ) {
    okNotes.push(
      'No hay comentarios sin resolver ni comentarios resueltos con la línea sin modificar.'
    );
  }

  if (!reviewAnalysis.hasAnyReviewers) {
    warnings.push('No hay revisores asignados ni revisiones enviadas en este PR.');
  } else if (reviewAnalysis.approvals.length === 0) {
    failures.push(
      'Hay revisores en el PR, pero no existe ninguna aprobación vigente (APPROVED).'
    );
  } else {
    okNotes.push(
      `El PR cuenta con ${reviewAnalysis.approvals.length} aprobación(es) vigente(s): ${reviewAnalysis.approvals.map((a) => a.author).join(', ')}.`
    );
  }

  if (reviewAnalysis.changesRequestedByOthers.length > 0) {
    const reviewers = reviewAnalysis.changesRequestedByOthers.map((c) => c.author).join(', ');
    failures.push(
      `Hay peticiones de cambios pendientes ("changes requested") de: ${reviewers}.`
    );
  }

  if (reviewAnalysis.changesRequestedByExcluded.length > 0) {
    const reviewers = reviewAnalysis.changesRequestedByExcluded.map((c) => c.author).join(', ');
    okNotes.push(
      `Existen peticiones de cambios pendientes de ${reviewers}, ignoradas según la política.`
    );
  }

  return { failures, warnings, okNotes };
}

function buildSummaryMarkdown({ pr, target, threadAnalysis, reviewAnalysis, evaluation }) {
  const lines = [
    `## Comprobación de PR externo: ${target.owner}/${target.repo}#${target.pullNumber}`,
    '',
    `- **PR**: [${pr.title || `#${target.pullNumber}`}](${pr.url || `https://github.com/${target.owner}/${target.repo}/pull/${target.pullNumber}`})`,
    `- **Estado de fusión**: \`${pr.mergeable}\` (\`${pr.mergeStateStatus}\`)`,
    `- **Hilos sin resolver**: ${threadAnalysis.unresolvedThreads.length}`,
    `- **Hilos resueltos sin cambiar la línea**: ${threadAnalysis.resolvedNotOutdatedThreads.length}`,
    `- **Aprobaciones vigentes**: ${reviewAnalysis.approvals.length}`,
    `- **Changes requested pendientes (excluyendo JJ)**: ${reviewAnalysis.changesRequestedByOthers.length}`,
    ''
  ];

  if (evaluation.warnings.length > 0) {
    lines.push('### Avisos');
    for (const warning of evaluation.warnings) {
      lines.push(`- ⚠️ ${warning}`);
    }
    lines.push('');
  }

  if (evaluation.failures.length > 0) {
    lines.push('### Fallos detectados');
    for (const failure of evaluation.failures) {
      lines.push(`- ${sorry(failure)}`);
    }
    lines.push('');
  } else {
    lines.push(`✔ Todas las comprobaciones obligatorias pasaron correctamente.`);
  }

  return lines.join('\n');
}

function setOutputs(core, { pr, threadAnalysis, reviewAnalysis, evaluation }) {
  if (typeof core?.setOutput !== 'function') return;
  core.setOutput('passed', String(evaluation.failures.length === 0));
  core.setOutput('mergeable', String(pr.mergeable || 'UNKNOWN'));
  core.setOutput('unresolved_threads', String(threadAnalysis.unresolvedThreads.length));
  core.setOutput(
    'resolved_not_outdated_threads',
    String(threadAnalysis.resolvedNotOutdatedThreads.length)
  );
  core.setOutput('approvals', String(reviewAnalysis.approvals.length));
  core.setOutput('changes_requested', String(reviewAnalysis.changesRequestedByOthers.length));
  core.setOutput('has_reviewers', String(reviewAnalysis.hasAnyReviewers));
}

/**
 * Punto de entrada principal ejecutado desde el workflow de GitHub Actions.
 */
async function checkExternalPr({
  github,
  core,
  prUrl,
  owner,
  repo,
  pullNumber,
  sleep
}) {
  let target;
  try {
    target = parsePrTarget({ prUrl, owner, repo, pullNumber });
  } catch (err) {
    core.setFailed(sorry(err.message));
    return null;
  }

  const pr = await fetchPullRequestData({
    github,
    owner: target.owner,
    repo: target.repo,
    pullNumber: target.pullNumber,
    sleep
  });

  const threadAnalysis = analyzeThreads(pr.reviewThreads, pr.changedPaths);
  const reviewAnalysis = analyzeReviews({
    prAuthorLogin: pr.author?.login,
    reviewRequests: pr.reviewRequests,
    reviews: pr.reviews
  });
  const evaluation = evaluatePullRequest({ pr, threadAnalysis, reviewAnalysis });

  setOutputs(core, { pr, threadAnalysis, reviewAnalysis, evaluation });

  for (const note of evaluation.okNotes) {
    core.info(all_good(note));
  }
  for (const warning of evaluation.warnings) {
    core.warning(warning);
  }

  if (core?.summary && typeof core.summary.addRaw === 'function') {
    const markdown = buildSummaryMarkdown({
      pr,
      target,
      threadAnalysis,
      reviewAnalysis,
      evaluation
    });
    await core.summary.addRaw(markdown).write();
  }

  if (evaluation.failures.length > 0) {
    core.setFailed(sorry(evaluation.failures.join(' | ')));
  }

  return { target, pr, threadAnalysis, reviewAnalysis, evaluation };
}

module.exports = {
  checkExternalPr,
  parsePrTarget,
  isBotActor,
  fetchPullRequestData,
  analyzeThreads,
  analyzeReviews,
  evaluatePullRequest,
  buildSummaryMarkdown
};
