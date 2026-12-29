import { implement, type MainFeature } from '@mempengy/feature-api/main';
import { estimateDiffTokens } from '@mempengy/shared/features/code-review/common/diff-parser';
import { hasPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import { normalizeHost, parseReviewUrl } from '@mempengy/shared/features/code-review/common/remote-url';
import type { LoadedReview, MatchedRemotePull, ReviewSessionSummary, ReviewSkillItem } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { gitAccountGatewaySecrets } from './server/gateway';
import { ReviewAuthManager } from './server/auth';
import { createHybridCodeLookup, createLocalCodeLookup } from './server/code-lookup';
import {
  detectGitRemote,
  detectGitRemotes,
  listGitRefs,
  loadLocalGitDiff,
  readLocalFileLines,
  resolveLocalCommitSha,
  resolveLocalUpstreamSha,
  splitFileLines,
  WORKING_TREE_REF
} from './server/git-provider';
import { GitHubProvider } from './server/github-provider';
import { GitLabProvider } from './server/gitlab-provider';
import { RepoCacheManager } from './server/repo-cache';
import { ReviewRunner, type ActiveReviewContext } from './server/review-runner';
import { settleWithin } from './server/settle';
import { codeReviewData } from './data';
import { codeReview, codeReviewContract } from '@mempengy/shared/features/code-review/shared';

export const codeReviewMain: MainFeature = {
  manifest: codeReview,
  gatewaySecrets: gitAccountGatewaySecrets,
  dataHalf: codeReviewData,
  async setup(context) {
    const kept = context.dataClient(codeReviewData.operations);
    const auth = new ReviewAuthManager(context);
    const github = new GitHubProvider(auth);
    const gitlab = new GitLabProvider(auth);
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

    const verifyLocalRepoForRemote = async (
      localRepoPath: string | null | undefined,
      expected: { source: 'github' | 'gitlab'; host: string; repoSlug: string }
    ): Promise<string | null> => {
      if (!localRepoPath) {
        return null;
      }

      try {
        context.assertFolderHere(localRepoPath);
        const knownGitLabHosts = auth.readSettings().gitlabServers.map((server) => server.baseUrl);
        const detected = await detectGitRemotes(localRepoPath, knownGitLabHosts);
        const matched = detected.some(
          (remote) =>
            remote.source === expected.source &&
            remote.repoSlug.toLowerCase() === expected.repoSlug.toLowerCase() &&
            normalizeHost(remote.host) === normalizeHost(expected.host)
        );

        return matched ? localRepoPath : null;
      } catch {
        return null;
      }
    };

    const detectRemotePullForLocalDiff = async (input: { repoPath: string; baseRef: string; headRef: string }): Promise<MatchedRemotePull | null> => {
      if (!input.repoPath || input.headRef === WORKING_TREE_REF) {
        return null;
      }

      try {
        context.assertFolderHere(input.repoPath);
        const knownGitLabHosts = auth.readSettings().gitlabServers.map((server) => server.baseUrl);
        const [headSha, baseSha, upstreamSha, remotes] = await Promise.all([
          resolveLocalCommitSha(input.repoPath, input.headRef),
          resolveLocalCommitSha(input.repoPath, input.baseRef),
          resolveLocalUpstreamSha(input.repoPath, input.headRef),
          detectGitRemotes(input.repoPath, knownGitLabHosts)
        ]);

        if (!headSha || remotes.length === 0) {
          return null;
        }

        for (const remote of remotes) {
          if (remote.source === 'github') {
            const cred = auth.getGitHubCredential();
            if (!cred || cred.needsReauth) {
              continue;
            }

            const [owner, repo] = remote.repoSlug.split('/');
            if (!owner || !repo) {
              continue;
            }

            const match = await github
              .findPullRequestByCommit(owner, repo, headSha, {
                baseRef: input.baseRef,
                baseSha: baseSha ?? undefined,
                upstreamSha: upstreamSha ?? undefined
              })
              .catch(() => null);
            if (match) {
              return match;
            }
          } else {
            const server = auth.findGitLabServerByHost(remote.host);
            if (!server) {
              continue;
            }

            const cred = auth.getGitLabCredential(server.id);
            if (!cred || cred.needsReauth) {
              continue;
            }

            const match = await gitlab
              .findMergeRequestByCommit(server.id, remote.repoSlug, headSha, {
                baseRef: input.baseRef,
                upstreamSha: upstreamSha ?? undefined
              })
              .catch(() => null);
            if (match) {
              return match;
            }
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
      resolveAuthHeader: () => Promise<{ origin: string; value: string } | undefined>;
      fetchRemoteFile: (filePath: string) => Promise<string>;
      blameRemoteFile: (filePath: string, startLine: number, endLine: number) => Promise<string>;
    }) => {
      let readyBareRepo: string | null = null;
      let syncPromise: Promise<string | null> | null = null;

      const ensureBareRepo = (): Promise<string | null> => {
        if (!syncPromise) {
          syncPromise = (async () => {
            try {
              const authHeader = await input.resolveAuthHeader();
              const result = await repoCache().ensureSnapshot({
                repoKey: input.repoKey,
                cloneUrl: input.cloneUrl,
                headSha: input.headSha,
                fallbackRef: input.fallbackRef,
                authHeader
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

      // Kick off background warm-up immediately without blocking PR/MR open.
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
      context.assertFolderHere(repoPath);
      const data = await loadLocalGitDiff(repoPath, baseRef, headRef);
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
        description: data.description,
        files: data.files,
        threads: localThreads,
        privateNotes,
        latestRun,
        estimatedTokens: estimateDiffTokens(data.files)
      };
      activeContexts.set(session.id, { review, lookup: createLocalCodeLookup(repoPath, headRef) });

      return review;
    };

    const loadGitHubPr = async (input: { owner: string; repo: string; number: number; localRepoPath?: string | null }): Promise<LoadedReview> => {
      const slug = `${input.owner}/${input.repo}`;
      const [data, verifiedLocalRepo] = await Promise.all([
        github.loadPullRequest(input.owner, input.repo, input.number),
        verifyLocalRepoForRemote(input.localRepoPath, { source: 'github', host: 'github.com', repoSlug: slug })
      ]);
      const { session, privateNotes, latestRun } = await kept.sessions.open({
        id: `gh:${slug}#${input.number}`,
        source: 'github',
        title: data.title,
        repoPath: verifiedLocalRepo,
        hostId: 'github.com',
        repoSlug: slug,
        externalId: String(input.number),
        baseRef: data.baseRef,
        headRef: data.headRef
      });

      const review: LoadedReview = {
        session,
        description: data.description,
        url: data.url,
        remoteState: data.remoteState,
        diffRefs: data.diffRefs,
        files: data.files,
        threads: data.threads,
        privateNotes,
        latestRun,
        estimatedTokens: estimateDiffTokens(data.files)
      };

      const fetchRemoteFile = (filePath: string) => github.fetchFileAtRef(input.owner, input.repo, filePath, data.diffRefs.headSha);
      const lookup = createRemoteLookup({
        repoKey: `github:github.com:${slug.toLowerCase()}`,
        cloneUrl: `https://github.com/${slug}.git`,
        headSha: data.diffRefs.headSha,
        fallbackRef: `refs/pull/${input.number}/head`,
        localRepoPath: verifiedLocalRepo,
        resolveAuthHeader: async () => {
          const token = await auth.requireGitHubToken();

          return { origin: 'https://github.com', value: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` };
        },
        fetchRemoteFile,
        blameRemoteFile: (filePath, startLine, endLine) => github.blameFile(input.owner, input.repo, data.diffRefs.headSha, filePath, startLine, endLine)
      });

      activeContexts.set(session.id, { review, lookup, fetchRemoteFile });

      return review;
    };

    const loadGitLabMr = async (input: { serverId: string; projectPath: string; iid: number; localRepoPath?: string | null }): Promise<LoadedReview> => {
      const server = auth.getGitLabServer(input.serverId);
      const host = server ? normalizeHost(server.baseUrl) : input.serverId;
      const [data, verifiedLocalRepo] = await Promise.all([
        gitlab.loadMergeRequest(input.serverId, input.projectPath, input.iid),
        verifyLocalRepoForRemote(input.localRepoPath, { source: 'gitlab', host, repoSlug: input.projectPath })
      ]);
      const { session, privateNotes, latestRun } = await kept.sessions.open({
        id: `gl:${input.serverId}:${input.projectPath}!${input.iid}`,
        source: 'gitlab',
        title: data.title,
        repoPath: verifiedLocalRepo,
        hostId: input.serverId,
        repoSlug: input.projectPath,
        externalId: String(input.iid),
        baseRef: data.baseRef,
        headRef: data.headRef
      });

      const review: LoadedReview = {
        session,
        description: data.description,
        url: data.url,
        remoteState: data.remoteState,
        diffRefs: data.diffRefs,
        files: data.files,
        threads: data.threads,
        privateNotes,
        latestRun,
        estimatedTokens: estimateDiffTokens(data.files)
      };

      const fetchRemoteFile = data.diffRefs
        ? (filePath: string) => gitlab.fetchFileAtRef(input.serverId, input.projectPath, filePath, data.diffRefs!.headSha)
        : undefined;
      const lookup =
        data.diffRefs && server && fetchRemoteFile
          ? createRemoteLookup({
              repoKey: `gitlab:${host}:${input.projectPath.toLowerCase()}`,
              cloneUrl: `${server.baseUrl}/${input.projectPath}.git`,
              headSha: data.diffRefs.headSha,
              fallbackRef: `refs/merge-requests/${input.iid}/head`,
              localRepoPath: verifiedLocalRepo,
              resolveAuthHeader: async () => {
                const token = await auth.requireGitLabToken(input.serverId);

                return { origin: new URL(server.baseUrl).origin, value: `Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}` };
              },
              fetchRemoteFile,
              blameRemoteFile: (filePath, startLine, endLine) =>
                gitlab.blameFile(input.serverId, input.projectPath, data.diffRefs!.headSha, filePath, startLine, endLine)
            })
          : undefined;

      activeContexts.set(session.id, { review, lookup, fetchRemoteFile });

      return review;
    };

    const reopen = async ({ source, repoPath, baseRef, headRef, hostId, repoSlug, externalId }: ReviewSessionSummary): Promise<void> => {
      if (source === 'git') {
        if (repoPath) {
          await openLocalDiff({ repoPath, baseRef, headRef });
        }
      } else if (source === 'github') {
        const [owner, repo] = (repoSlug ?? '').split('/');
        await loadGitHubPr({ owner, repo, number: Number(externalId), localRepoPath: repoPath });
      } else {
        await loadGitLabMr({ serverId: hostId ?? 'gitlab.com', projectPath: repoSlug ?? '', iid: Number(externalId), localRepoPath: repoPath });
      }
    };

    return {
      // Busy while a review or question is being answered, or a sign-in or token renewal is under way. An open diff is not counted: it
      // is only held so that it can be acted on, and is opened again as after a restart.
      isBusy: () => auth.isBusy() || runner.isBusy(),
      ipc: implement(codeReviewContract, {
        getConfig: () => auth.getConfigView(),
        setPreferences: (patch) => auth.setPreferences(patch),
        listSkills: (repoPath) => {
          const all = context.skills.list(repoPath ?? null).filter((skill) => skill.enabled && !skill.error);

          return all.map<ReviewSkillItem>((skill) => {
            let estimatedTokens = 250;
            try {
              const body = context.skills.read(skill.id, repoPath ?? null);
              estimatedTokens = Math.max(50, Math.ceil(body.length / 4));
            } catch {
              // Keep fallback estimate
            }

            return { id: skill.id, name: skill.name, description: skill.description, estimatedTokens };
          });
        },

        startGitHubSignIn: () => auth.startGitHubSignIn(),
        signInGitHubWithToken: (token) => auth.signInGitHubWithToken(token),
        cancelSignIn: (flowId) => auth.cancelSignIn(flowId),
        signOutGitHub: () => auth.signOutGitHub(),
        saveGitLabServer: (input) => auth.saveGitLabServer(input),
        removeGitLabServer: (serverId) => auth.removeGitLabServer(serverId),
        startGitLabSignIn: (serverId) => auth.startGitLabSignIn(serverId),
        signInGitLabWithToken: ({ serverId, token }) => auth.signInGitLabWithToken(serverId, token),
        signOutGitLab: (serverId) => auth.signOutGitLab(serverId),

        openUrl: async ({ url, localRepoPath }) => {
          const parsed = parseReviewUrl(url);
          if (!parsed) {
            throw new Error(copy.errors.invalidUrl);
          }

          if (parsed.source === 'github') {
            return loadGitHubPr({ owner: parsed.owner, repo: parsed.repo, number: parsed.number, localRepoPath });
          }

          let server = auth.findGitLabServerByHost(parsed.host);
          if (!server) {
            auth.saveGitLabServer({ baseUrl: parsed.baseUrl, label: parsed.host });
            server = auth.findGitLabServerByHost(parsed.host);
          }

          if (!server) {
            throw new Error(`Could not register GitLab server ${parsed.host}.`);
          }

          return loadGitLabMr({ serverId: server.id, projectPath: parsed.projectPath, iid: parsed.iid, localRepoPath });
        },

        listRecentSessions: (source) => kept.sessions.list(source),
        listGitRefs: async (repoPath) => {
          context.assertFolderHere(repoPath);

          return listGitRefs(repoPath);
        },
        detectRemote: async (repoPath) => {
          context.assertFolderHere(repoPath);
          const servers = auth.readSettings().gitlabServers;
          const detected = await detectGitRemote(
            repoPath,
            servers.map((server) => server.baseUrl)
          );
          if (detected?.source === 'gitlab') {
            const matched = auth.findGitLabServerByHost(detected.host);

            return { ...detected, serverId: matched?.id };
          }

          return detected;
        },

        detectLocalPull: (input) => detectRemotePullForLocalDiff(input),

        listGitHubRepos: () => github.listRepos(),
        listGitHubPrs: (query) => github.listPullRequests(query),
        listGitLabProjects: (serverId) => gitlab.listProjects(serverId),
        listGitLabMrs: (query) => gitlab.listMergeRequests(query),

        loadGitDiff: async (input) => {
          const review = await openLocalDiff(input);
          const { session } = review;
          const { repoPath, baseRef, headRef } = input;

          // Non-blocking background detection: if the compared commit matches an active or merged PR/MR,
          // auto-upgrade to the remote PR/MR session with the verified local repo attached.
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

                let linked: LoadedReview;
                if (match.source === 'github') {
                  const [owner, repo] = match.repoSlug.split('/');
                  linked = await loadGitHubPr({ owner, repo, number: match.number, localRepoPath: repoPath });
                } else {
                  linked = await loadGitLabMr({
                    serverId: match.serverId ?? 'gitlab.com',
                    projectPath: match.repoSlug,
                    iid: match.number,
                    localRepoPath: repoPath
                  });
                }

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

        loadGitHubPr,
        loadGitLabMr,

        setFileViewed: ({ sessionId, filePath, viewed }) => kept.sessions.setFileViewed(sessionId, filePath, viewed),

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
              const modelRef = auth.readSettings().reviewModel;
              void runner.answerLocalMention({ active, thread, question: input.body, modelRef });
            }

            return thread;
          }

          if (session.source === 'github') {
            assertNoRemotePersonaMention(input.body, copy.sources.github);
            const [owner, repo] = (session.repoSlug ?? '').split('/');
            const number = Number(session.externalId);
            const commitId = active.review.diffRefs?.headSha ?? '';
            const created = await github.createReviewComment({
              owner,
              repo,
              number,
              commitId,
              filePath: input.filePath,
              side: input.side,
              line: input.lineStart,
              body: input.body
            });
            active.review.threads = [...active.review.threads, created];

            return created;
          }

          assertNoRemotePersonaMention(input.body, copy.sources.gitlab);
          const diffRefs = active.review.diffRefs;
          if (!diffRefs) {
            throw new Error('Missing GitLab diff SHAs for line comment.');
          }

          const created = await gitlab.createDiscussion({
            serverId: session.hostId ?? 'gitlab.com',
            projectPath: session.repoSlug ?? '',
            iid: Number(session.externalId),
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
              const modelRef = auth.readSettings().reviewModel;
              void runner.answerLocalMention({ active, thread: updated, question: body, modelRef });
            }

            return updated;
          }

          if (session.source === 'github') {
            assertNoRemotePersonaMention(body, copy.sources.github);
            const [owner, repo] = (session.repoSlug ?? '').split('/');
            const number = Number(session.externalId);
            const existing = active.review.threads.find((thread) => thread.id === threadId);
            const rootCommentId = existing?.comments[0]?.id;
            if (!rootCommentId) {
              throw new Error('Could not find parent comment to reply to.');
            }

            const updated = await github.replyToComment({ owner, repo, number, rootCommentId, threadId, body });
            active.review.threads = active.review.threads.map((thread) => (thread.id === threadId ? updated : thread));

            return updated;
          }

          assertNoRemotePersonaMention(body, copy.sources.gitlab);
          const updated = await gitlab.replyToDiscussion({
            serverId: session.hostId ?? 'gitlab.com',
            projectPath: session.repoSlug ?? '',
            iid: Number(session.externalId),
            discussionId: threadId,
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

          if (session.source === 'github') {
            const isResolved = await github.setThreadResolved(threadId, resolved);
            active.review.threads = active.review.threads.map((thread) => (thread.id === threadId ? { ...thread, isResolved } : thread));

            return active.review.threads.find((thread) => thread.id === threadId)!;
          }

          const isResolved = await gitlab.setDiscussionResolved({
            serverId: session.hostId ?? 'gitlab.com',
            projectPath: session.repoSlug ?? '',
            iid: Number(session.externalId),
            discussionId: threadId,
            isResolved: resolved
          });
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

          if (session.source === 'github') {
            const [owner, repo] = (session.repoSlug ?? '').split('/');
            await github.deleteComment(owner, repo, commentId);
          } else {
            await gitlab.deleteNote({
              serverId: session.hostId ?? 'gitlab.com',
              projectPath: session.repoSlug ?? '',
              iid: Number(session.externalId),
              discussionId: threadId,
              noteId: commentId
            });
          }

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
          const modelRef = input.modelRef !== undefined ? input.modelRef : auth.readSettings().reviewModel;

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
          const { review, lookup, fetchRemoteFile } = await requireActive(sessionId);
          if (lookup) {
            return lookup.readFileLines(filePath);
          }

          const { repoPath, source, headRef } = review.session;
          if (fetchRemoteFile) {
            const content = await fetchRemoteFile(filePath);

            return content ? splitFileLines(content) : null;
          }

          return repoPath && source === 'git' ? readLocalFileLines(repoPath, filePath, headRef) : null;
        },

        dismissPrivateNote: ({ noteId }) => kept.notes.dismiss(noteId),

        startFullDiffReview: async ({ sessionId, modelRef, skillIds, instructions }) => {
          const active = await requireActive(sessionId);
          const currentSettings = auth.readSettings();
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
        await Promise.all([auth.dispose(), runner.dispose(), ...[...repoCaches.values()].map((cache) => cache.dispose())]);
        await settleWithin(background);
        activeContexts.clear();
      }
    };
  }
};
