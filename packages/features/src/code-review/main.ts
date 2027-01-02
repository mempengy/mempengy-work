import { estimateDiffTokens, implement, type MainFeature } from '@mempengy/feature-api/main';
import { hasPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import type { LoadedReview, MatchedRemotePull, RepoRef, ReviewSessionSummary } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { createHybridCodeLookup, createLocalCodeLookup } from './server/code-lookup';
import {
  listGitRefs,
  listGitRemoteUrls,
  loadLocalGitDiff,
  readLocalFileLines,
  resolveLocalCommitSha,
  resolveLocalUpstreamSha,
  splitFileLines,
  WORKING_TREE_REF
} from './server/git-provider';
import { readPreferences } from './server/preferences';
import { RepoCacheManager } from './server/repo-cache';
import { ReviewRunner, type ActiveReviewContext } from './server/review-runner';
import { settleWithin } from './server/settle';
import { codeReviewData } from './data';
import { accountHandlers, codeReviewControl, recordHandlers } from './server/control';
import { codeReview, codeReviewContract } from '@mempengy/shared/features/code-review/shared';

/** A repository on this machine: what the window and the records call it, and where it is now. */
interface LocalRepository {
  source: string;
  folder: string;
}

export const codeReviewMain: MainFeature = {
  manifest: codeReview,
  dataHalf: codeReviewData,
  controlSetup: codeReviewControl,
  async setup(context) {
    const kept = context.dataClient(codeReviewData.operations);
    const runner = new ReviewRunner(context, kept);
    // The cache folder is the caller's own, so each user's clones are kept and served apart.
    const repoCaches = new Map<string, RepoCacheManager>();
    let isClosed = false;
    /** Look-ups that go on after the call that started them has been answered. */
    const background = new Set<Promise<unknown>>();
    const repoCache = (): RepoCacheManager => {
      if (isClosed) {
        throw new Error('Code review has closed.');
      }

      const dir = context.cacheDir();
      let cache = repoCaches.get(dir);
      if (!cache) {
        cache = new RepoCacheManager(dir);
        repoCaches.set(dir, cache);
      }

      return cache;
    };

    const activeContexts = new Map<string, ActiveReviewContext>();

    const requireHosting = () => {
      if (!context.gitHosting) {
        throw new Error('Git hosting is not available here.');
      }

      return context.gitHosting;
    };

    const requireReviewApi = async (serverId: string) => {
      const hosting = requireHosting();
      const api = await hosting.review(serverId);
      if (!api) {
        throw new Error('Sign in to this server in Settings → Connections → Git first.');
      }

      return api;
    };

    const serverLabelOf = async (serverId: string): Promise<string> => {
      const servers = (await context.gitHosting?.servers()) ?? [];

      return servers.find((server) => server.id === serverId)?.label ?? serverId;
    };

    const matchedRemotesIn = async (folder: string): Promise<RepoRef[]> => {
      const hosting = context.gitHosting;
      if (!hosting) {
        return [];
      }

      const urls = await listGitRemoteUrls(folder);
      const matches = await Promise.all(urls.map((url) => hosting.matchRemote(url)));
      const seen = new Set<string>();
      const remotes: RepoRef[] = [];
      for (const match of matches) {
        if (!match) {
          continue;
        }

        const key = `${match.serverId}:${match.slug.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          remotes.push(match);
        }
      }

      return remotes;
    };

    const verifyLocalRepoForRemote = async (localRepoPath: string | null | undefined, expected: RepoRef): Promise<LocalRepository | null> => {
      if (!localRepoPath) {
        return null;
      }

      try {
        const folder = await context.openFolder(localRepoPath);
        const detected = await matchedRemotesIn(folder);
        const matched = detected.some((remote) => remote.serverId === expected.serverId && remote.slug.toLowerCase() === expected.slug.toLowerCase());

        return matched ? { source: localRepoPath, folder } : null;
      } catch {
        return null;
      }
    };

    const detectRemotePullForLocalDiff = async (input: { repoPath: string; baseRef: string; headRef: string }): Promise<MatchedRemotePull | null> => {
      if (!input.repoPath || input.headRef === WORKING_TREE_REF || !context.gitHosting) {
        return null;
      }

      try {
        const folder = await context.openFolder(input.repoPath);
        const [headSha, baseSha, upstreamSha, remotes] = await Promise.all([
          resolveLocalCommitSha(folder, input.headRef),
          resolveLocalCommitSha(folder, input.baseRef),
          resolveLocalUpstreamSha(folder, input.headRef),
          matchedRemotesIn(folder)
        ]);

        if (!headSha || remotes.length === 0) {
          return null;
        }

        for (const remote of remotes) {
          const api = await context.gitHosting.review(remote.serverId);
          if (!api) {
            continue;
          }

          const match = await api
            .findChangeRequestByCommit(remote, headSha, {
              baseRef: input.baseRef,
              baseSha: baseSha ?? undefined,
              upstreamSha: upstreamSha ?? undefined
            })
            .catch(() => null);
          if (match) {
            return match;
          }
        }

        return null;
      } catch {
        return null;
      }
    };

    const createRemoteLookup = (input: {
      repoKey: string;
      cloneUrl: string;
      headSha: string;
      fallbackRef: string;
      localRepoPath: string | null;
      fetchRemoteFile: (filePath: string) => Promise<string>;
      blameRemoteFile?: (filePath: string, startLine: number, endLine: number) => Promise<string>;
    }) => {
      let readyBareRepo: string | null = null;
      let syncPromise: Promise<string | null> | null = null;

      const ensureBareRepo = (): Promise<string | null> => {
        if (!syncPromise) {
          syncPromise = (async () => {
            try {
              const hosting = context.gitHosting;
              const result = await repoCache().ensureSnapshot({
                repoKey: input.repoKey,
                cloneUrl: input.cloneUrl,
                headSha: input.headSha,
                fallbackRef: input.fallbackRef,
                gitEnv: hosting ? () => hosting.gitEnv() : undefined
              });
              readyBareRepo = result.bareRepoPath;

              return result.bareRepoPath;
            } catch {
              return null;
            }
          })();
        }

        return syncPromise;
      };

      // Kick off background warm-up immediately without blocking change-request open.
      if (!input.localRepoPath) {
        void ensureBareRepo();
      } else {
        void repoCache()
          .hasSnapshotCommit(input.repoKey, input.headSha)
          .then((existing) => {
            if (existing) {
              readyBareRepo = existing;
            }
          });
      }

      return createHybridCodeLookup({
        localRepoPath: input.localRepoPath,
        headSha: input.headSha,
        ensureBareRepo,
        getReadyBareRepo: () => readyBareRepo,
        withRepoReader: (bareRepoPath, fn) => repoCache().withReader(bareRepoPath, fn),
        fetchRemoteFile: input.fetchRemoteFile,
        blameRemoteFile: input.blameRemoteFile
      });
    };

    /**
     * The open review, to act on. One that is not open here any more (the app was restarted) is opened again from what is kept of it,
     * which gives nothing for a review that is not the caller's.
     */
    const requireActive = async (sessionId: string): Promise<ActiveReviewContext> => {
      const open = activeContexts.get(sessionId);
      if (open) {
        return open;
      }

      const session = await kept.sessions.get(sessionId);
      if (session) {
        await reopen(session);
      }

      const reopened = activeContexts.get(sessionId);
      if (!reopened) {
        throw new Error('Open the diff first before taking actions on it.');
      }

      return reopened;
    };

    const assertNoRemotePersonaMention = (body: string, remoteName: string) => {
      const persona = context.personaName();
      if (hasPersonaMention(body, persona)) {
        throw new Error(copy.errors.mentionBlocked(persona, remoteName));
      }
    };

    const openLocalDiff = async ({ repoPath, baseRef, headRef }: { repoPath: string; baseRef: string; headRef: string }): Promise<LoadedReview> => {
      const folder = await context.openFolder(repoPath);
      const diff = await loadLocalGitDiff(folder, baseRef, headRef);
      const { session, localThreads, privateNotes, latestRun } = await kept.sessions.open({
        id: `git:${repoPath}:${baseRef}..${headRef}`,
        source: 'git',
        title: `${baseRef} ← ${headRef === WORKING_TREE_REF ? copy.git.uncommitted : headRef}`,
        repoPath,
        hostId: null,
        repoSlug: null,
        externalId: null,
        baseRef,
        headRef
      });
      const review: LoadedReview = {
        session,
        description: diff.description,
        files: diff.files,
        threads: localThreads,
        privateNotes,
        latestRun,
        estimatedTokens: estimateDiffTokens(diff.files)
      };
      activeContexts.set(session.id, { review, lookup: createLocalCodeLookup(folder, headRef), folder });

      return review;
    };

    const loadChangeRequest = async (input: { serverId: string; slug: string; number: number; localRepoPath?: string | null }): Promise<LoadedReview> => {
      const hosting = requireHosting();
      const api = await requireReviewApi(input.serverId);
      const ref = { serverId: input.serverId, slug: input.slug, number: input.number };
      const repo: RepoRef = { serverId: input.serverId, slug: input.slug };
      const [loaded, verifiedLocalRepo, cloneUrl] = await Promise.all([
        api.loadChangeRequest(ref),
        verifyLocalRepoForRemote(input.localRepoPath, repo),
        hosting.cloneUrl(repo)
      ]);
      const { session, privateNotes, latestRun } = await kept.sessions.open({
        id: `remote:${input.serverId}:${input.slug}#${input.number}`,
        source: 'remote',
        title: loaded.title,
        repoPath: verifiedLocalRepo?.source ?? null,
        hostId: input.serverId,
        repoSlug: input.slug,
        externalId: String(input.number),
        baseRef: loaded.baseRef,
        headRef: loaded.headRef
      });

      const review: LoadedReview = {
        session,
        description: loaded.description,
        url: loaded.url,
        remoteState: loaded.state,
        diffRefs: loaded.diffRefs,
        files: loaded.files,
        threads: loaded.threads,
        privateNotes,
        latestRun,
        estimatedTokens: estimateDiffTokens(loaded.files)
      };

      const headSha = loaded.diffRefs.headSha;
      const fetchRemoteFile = headSha ? (filePath: string) => api.readFile(repo, filePath, headSha) : undefined;
      const blameRemoteFile =
        headSha && api.blame
          ? (filePath: string, startLine: number, endLine: number) => api.blame!(repo, headSha, filePath, { start: startLine, end: endLine })
          : undefined;
      const lookup =
        headSha && cloneUrl && fetchRemoteFile
          ? createRemoteLookup({
              repoKey: `${input.serverId}:${input.slug.toLowerCase()}`,
              cloneUrl,
              headSha,
              fallbackRef: loaded.headFetchRef,
              localRepoPath: verifiedLocalRepo?.folder ?? null,
              fetchRemoteFile,
              blameRemoteFile
            })
          : undefined;

      activeContexts.set(session.id, { review, lookup, fetchRemoteFile, folder: verifiedLocalRepo?.folder });

      return review;
    };

    const reopen = async ({ source, repoPath, baseRef, headRef, hostId, repoSlug, externalId }: ReviewSessionSummary): Promise<void> => {
      if (source === 'git') {
        if (repoPath) {
          await openLocalDiff({ repoPath, baseRef, headRef });
        }

        return;
      }

      if (hostId && repoSlug && externalId) {
        await loadChangeRequest({ serverId: hostId, slug: repoSlug, number: Number(externalId), localRepoPath: repoPath });
      }
    };

    return {
      isBusy: () => runner.isBusy(),
      ipc: implement(codeReviewContract, {
        ...accountHandlers(context),
        ...recordHandlers(context.skills, kept),

        openUrl: async ({ url, localRepoPath }) => {
          const hosting = requireHosting();
          const parsed = await hosting.parseChangeRequestUrl(url);
          if (!parsed) {
            throw new Error(copy.errors.invalidUrl);
          }

          return loadChangeRequest({ serverId: parsed.serverId, slug: parsed.slug, number: parsed.number, localRepoPath });
        },

        listGitRefs: async (repoPath) => listGitRefs(await context.openFolder(repoPath)),
        detectRemote: async (repoPath) => {
          const folder = await context.openFolder(repoPath);
          const remotes = await matchedRemotesIn(folder);

          return remotes[0] ?? null;
        },

        detectLocalPull: (input) => detectRemotePullForLocalDiff(input),

        loadGitDiff: async (input) => {
          const review = await openLocalDiff(input);
          const { session } = review;
          const { repoPath, baseRef, headRef } = input;

          // Non-blocking background detection: if the compared commit matches an active or merged change request,
          // auto-upgrade to the remote session with the verified local repo attached.
          if (headRef !== WORKING_TREE_REF) {
            const upgrade = detectRemotePullForLocalDiff({ repoPath, baseRef, headRef })
              .then(async (match) => {
                if (!match || isClosed) {
                  return;
                }

                if (match.matchKind === 'branch_diverged') {
                  const current = activeContexts.get(session.id);
                  if (current) {
                    current.review.linkedPullHint = match;
                  }

                  context.push(codeReviewContract, 'reviewPullHint', { sessionId: session.id, hint: match });

                  return;
                }

                const linked = await loadChangeRequest({
                  serverId: match.serverId,
                  slug: match.slug,
                  number: match.number,
                  localRepoPath: repoPath
                });
                context.push(codeReviewContract, 'reviewLinked', { previousSessionId: session.id, review: linked });
              })
              .catch(() => {
                // Keep local diff quietly on any network/auth failure
              });
            background.add(upgrade);
            void upgrade.finally(() => background.delete(upgrade));
          }

          return review;
        },

        loadChangeRequest,

        createComment: async (input) => {
          const active = await requireActive(input.sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const thread = await kept.threads.create({
              sessionId: session.id,
              filePath: input.filePath,
              side: input.side,
              lineStart: input.lineStart,
              lineEnd: input.lineEnd,
              body: input.body
            });
            active.review.threads = await kept.threads.list(session.id);

            if (hasPersonaMention(input.body, context.personaName())) {
              const modelRef = readPreferences(context.settings).reviewModel;
              void runner.answerLocalMention({ active, thread, question: input.body, modelRef });
            }

            return thread;
          }

          const serverId = session.hostId ?? '';
          assertNoRemotePersonaMention(input.body, await serverLabelOf(serverId));
          const diffRefs = active.review.diffRefs;
          if (!diffRefs) {
            throw new Error('Missing diff commit SHAs for line comment.');
          }

          const api = await requireReviewApi(serverId);
          const created = await api.createThread({
            request: { serverId, slug: session.repoSlug ?? '', number: Number(session.externalId) },
            diffRefs,
            filePath: input.filePath,
            side: input.side,
            line: input.lineStart,
            body: input.body
          });
          active.review.threads = [...active.review.threads, created];

          return created;
        },

        replyComment: async ({ sessionId, threadId, body }) => {
          const active = await requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const updated = await kept.threads.reply(threadId, body, 'user');
            active.review.threads = await kept.threads.list(session.id);

            if (hasPersonaMention(body, context.personaName())) {
              const modelRef = readPreferences(context.settings).reviewModel;
              void runner.answerLocalMention({ active, thread: updated, question: body, modelRef });
            }

            return updated;
          }

          const serverId = session.hostId ?? '';
          assertNoRemotePersonaMention(body, await serverLabelOf(serverId));
          const existing = active.review.threads.find((thread) => thread.id === threadId);
          const rootCommentId = existing?.comments[0]?.id ?? '';
          const api = await requireReviewApi(serverId);
          const updated = await api.reply({
            request: { serverId, slug: session.repoSlug ?? '', number: Number(session.externalId) },
            threadId,
            rootCommentId,
            body
          });
          active.review.threads = active.review.threads.map((thread) => (thread.id === threadId ? updated : thread));

          return updated;
        },

        setThreadResolved: async ({ sessionId, threadId, resolved }) => {
          const active = await requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const updated = await kept.threads.setResolved(threadId, resolved);
            active.review.threads = await kept.threads.list(session.id);

            return updated;
          }

          const serverId = session.hostId ?? '';
          const api = await requireReviewApi(serverId);
          const isResolved = await api.setResolved(
            { request: { serverId, slug: session.repoSlug ?? '', number: Number(session.externalId) }, threadId },
            resolved
          );
          active.review.threads = active.review.threads.map((thread) => (thread.id === threadId ? { ...thread, isResolved } : thread));

          return active.review.threads.find((thread) => thread.id === threadId)!;
        },

        deleteComment: async ({ sessionId, threadId, commentId }) => {
          const active = await requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const result = await kept.threads.deleteComment(threadId, commentId);
            active.review.threads = await kept.threads.list(session.id);

            return result;
          }

          const serverId = session.hostId ?? '';
          const api = await requireReviewApi(serverId);
          await api.deleteComment({
            request: { serverId, slug: session.repoSlug ?? '', number: Number(session.externalId) },
            threadId,
            commentId
          });

          let threadDeleted = false;
          active.review.threads = active.review.threads.flatMap((thread) => {
            if (thread.id !== threadId) {
              return [thread];
            }

            const remaining = thread.comments.filter((comment) => comment.id !== commentId);
            if (remaining.length === 0) {
              threadDeleted = true;

              return [];
            }

            return [{ ...thread, comments: remaining }];
          });

          return { threadDeleted };
        },

        askPrivateNote: async (input) => {
          const active = await requireActive(input.sessionId);
          const modelRef = input.modelRef !== undefined ? input.modelRef : readPreferences(context.settings).reviewModel;

          return runner.startPrivateQuestion({
            active,
            remoteThreadId: input.remoteThreadId,
            parentNoteId: input.parentNoteId,
            filePath: input.filePath,
            side: input.side,
            line: input.line,
            question: input.question,
            modelRef
          });
        },

        readFileLines: async ({ sessionId, filePath }) => {
          const { review, lookup, fetchRemoteFile, folder } = await requireActive(sessionId);
          if (lookup) {
            return lookup.readFileLines(filePath);
          }

          const { source, headRef } = review.session;
          if (fetchRemoteFile) {
            const content = await fetchRemoteFile(filePath);

            return content ? splitFileLines(content) : null;
          }

          return folder && source === 'git' ? readLocalFileLines(folder, filePath, headRef) : null;
        },

        startFullDiffReview: async ({ sessionId, modelRef, skillIds, instructions }) => {
          const active = await requireActive(sessionId);
          const currentSettings = readPreferences(context.settings);
          const chosenModel = modelRef !== undefined ? modelRef : currentSettings.reviewModel;
          const chosenSkills = skillIds ?? currentSettings.reviewSkillIds;

          return runner.startFullDiffReview({
            active,
            modelRef: chosenModel,
            skillIds: chosenSkills,
            instructions
          });
        },

        cancelReviewRun: (runId) => runner.cancelRun(runId)
      }),
      exportData: () => kept.backup.export(),
      onQuit: async () => {
        isClosed = true;
        await Promise.all([runner.dispose(), ...[...repoCaches.values()].map((cache) => cache.dispose())]);
        await settleWithin(background);
        activeContexts.clear();
      }
    };
  }
};
