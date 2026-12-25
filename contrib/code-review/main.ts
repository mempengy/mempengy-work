import { implement, type MainFeature } from '../../src/feature-api/main';
import { estimateDiffTokens } from './common/diff-parser';
import { hasPersonaMention } from './common/mention-guard';
import { parseReviewUrl } from './common/remote-url';
import type { LoadedReview, ReviewSkillItem } from './common/types';
import { copy } from './copy';
import { ReviewAuthManager } from './server/auth';
import { detectGitRemote, listGitRefs, loadLocalGitDiff, readLocalFileLines, splitFileLines } from './server/git-provider';
import { GitHubProvider } from './server/github-provider';
import { GitLabProvider } from './server/gitlab-provider';
import { ReviewRunner, type ActiveReviewContext } from './server/review-runner';
import { CodeReviewStore, STORE_STEPS } from './server/store';
import { codeReview, codeReviewContract } from './shared';

export const codeReviewMain: MainFeature = {
  manifest: codeReview,
  setup(context) {
    const db = context.database(STORE_STEPS);
    const store = new CodeReviewStore(db);
    const auth = new ReviewAuthManager(context);
    const github = new GitHubProvider(auth);
    const gitlab = new GitLabProvider(auth);
    const runner = new ReviewRunner(context, store);
    const activeContexts = new Map<string, ActiveReviewContext>();

    const requireActive = (sessionId: string): ActiveReviewContext => {
      const active = activeContexts.get(sessionId);
      if (!active) {
        throw new Error('Open the diff first before taking actions on it.');
      }

      return active;
    };

    const assertNoRemotePersonaMention = (body: string, remoteName: string) => {
      const persona = context.personaName();
      if (hasPersonaMention(body, persona)) {
        throw new Error(copy.errors.mentionBlocked(persona, remoteName));
      }
    };

    const loadGitHubPr = async (input: { owner: string; repo: string; number: number; localRepoPath?: string | null }): Promise<LoadedReview> => {
      const data = await github.loadPullRequest(input.owner, input.repo, input.number);
      const slug = `${input.owner}/${input.repo}`;
      const session = store.upsertSession({
        id: `gh:${slug}#${input.number}`,
        source: 'github',
        title: data.title,
        repoPath: input.localRepoPath ?? null,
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
        diffRefs: data.diffRefs,
        files: data.files,
        threads: data.threads,
        privateNotes: store.listPrivateNotes(session.id),
        latestRun: store.latestReviewRun(session.id),
        estimatedTokens: estimateDiffTokens(data.files)
      };

      activeContexts.set(session.id, {
        review,
        fetchRemoteFile: (filePath) => github.fetchFileAtRef(input.owner, input.repo, filePath, data.diffRefs.headSha)
      });

      return review;
    };

    const loadGitLabMr = async (input: { serverId: string; projectPath: string; iid: number; localRepoPath?: string | null }): Promise<LoadedReview> => {
      const data = await gitlab.loadMergeRequest(input.serverId, input.projectPath, input.iid);
      const session = store.upsertSession({
        id: `gl:${input.serverId}:${input.projectPath}!${input.iid}`,
        source: 'gitlab',
        title: data.title,
        repoPath: input.localRepoPath ?? null,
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
        diffRefs: data.diffRefs,
        files: data.files,
        threads: data.threads,
        privateNotes: store.listPrivateNotes(session.id),
        latestRun: store.latestReviewRun(session.id),
        estimatedTokens: estimateDiffTokens(data.files)
      };

      activeContexts.set(session.id, {
        review,
        fetchRemoteFile: data.diffRefs ? (filePath) => gitlab.fetchFileAtRef(input.serverId, input.projectPath, filePath, data.diffRefs!.headSha) : undefined
      });

      return review;
    };

    return {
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

        listRecentSessions: (source) => store.listSessions(source),
        listGitRefs: (repoPath) => listGitRefs(repoPath),
        detectRemote: async (repoPath) => {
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

        listGitHubRepos: () => github.listRepos(),
        listGitHubPrs: (query) => github.listPullRequests(query),
        listGitLabProjects: (serverId) => gitlab.listProjects(serverId),
        listGitLabMrs: (query) => gitlab.listMergeRequests(query),

        loadGitDiff: async ({ repoPath, baseRef, headRef }) => {
          const data = await loadLocalGitDiff(repoPath, baseRef, headRef);
          const session = store.upsertSession({
            id: `git:${repoPath}:${baseRef}..${headRef}`,
            source: 'git',
            title: `${baseRef} ← ${headRef === '__WORKING_TREE__' ? copy.git.uncommitted : headRef}`,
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
            threads: store.listLocalThreads(session.id),
            privateNotes: store.listPrivateNotes(session.id),
            latestRun: store.latestReviewRun(session.id),
            estimatedTokens: estimateDiffTokens(data.files)
          };

          activeContexts.set(session.id, { review });

          return review;
        },

        loadGitHubPr,
        loadGitLabMr,

        setFileViewed: ({ sessionId, filePath, viewed }) => {
          const updated = store.setFileViewed(sessionId, filePath, viewed);
          const active = activeContexts.get(sessionId);
          if (active) {
            active.review.session.viewedFiles = updated;
          }

          return updated;
        },

        createComment: async (input) => {
          const active = requireActive(input.sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const thread = store.createLocalThread({
              sessionId: session.id,
              filePath: input.filePath,
              side: input.side,
              lineStart: input.lineStart,
              lineEnd: input.lineEnd,
              body: input.body
            });
            active.review.threads = store.listLocalThreads(session.id);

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
          const active = requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const updated = store.replyLocalThread(threadId, body, 'user');
            active.review.threads = store.listLocalThreads(session.id);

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
          const active = requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const updated = store.setLocalThreadResolved(threadId, resolved);
            active.review.threads = store.listLocalThreads(session.id);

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
          const active = requireActive(sessionId);
          const session = active.review.session;

          if (session.source === 'git') {
            const result = store.deleteLocalComment(threadId, commentId);
            active.review.threads = store.listLocalThreads(session.id);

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
          const active = requireActive(input.sessionId);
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
          const { review, fetchRemoteFile } = requireActive(sessionId);
          const { repoPath, source, headRef } = review.session;
          if (fetchRemoteFile) {
            const content = await fetchRemoteFile(filePath);

            return content ? splitFileLines(content) : null;
          }

          return repoPath && source === 'git' ? readLocalFileLines(repoPath, filePath, headRef) : null;
        },

        dismissPrivateNote: ({ sessionId, noteId }) => {
          store.dismissPrivateNote(noteId);
          const active = activeContexts.get(sessionId);
          if (active) {
            active.review.privateNotes = active.review.privateNotes.filter((note) => note.id !== noteId);
          }
        },

        startFullDiffReview: async ({ sessionId, modelRef, skillIds, instructions }) => {
          const active = requireActive(sessionId);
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
      exportData: () => store.exportData(),
      onQuit: () => {
        auth.dispose();
        runner.dispose();
      }
    };
  }
};
