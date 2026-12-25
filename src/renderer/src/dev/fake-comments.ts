import { copy } from '../../../themes/active';
import type { Comment } from '../../../shared/ipc';
import type { Answers } from './fake-answers';

export let fakeComments: Comment[] = [];
let fakeCid = 0;

export const commentAnswers: Answers = {
  'comments:list': async (...args) => fakeComments.filter((comment) => !args[1] || comment.docId === args[1]),
  'comments:ask': async () => {},
  'comments:add': async (...args) => {
    const comment = {
      id: ++fakeCid,
      docId: args[1],
      parentId: null,
      quote: args[2].quote,
      anchor: args[2].anchor ?? null,
      // No deck engine here: the pin keeps the spot that was picked, on the slide of that number.
      pin: args[2].spot ? { ...(args[2].spot as Record<string, unknown>) } : null,
      body: args[3],
      author: 'user' as const,
      resolved: false,
      createdAt: Date.now()
    };
    fakeComments.push(comment);

    return comment;
  },
  'comments:anchor': async (...args) => {
    const comment = fakeComments.find((candidate) => candidate.id === args[1]);
    if (comment) {
      comment.anchor = args[2];
    }
  },
  'comments:pin': async (...args) => {
    const [, id] = args;
    const spot = args[2] as { slide: number; at?: { x: number; y: number } };
    // A new object, as one that came over IPC would be, so that the change is noticed.
    fakeComments = fakeComments.map((comment) =>
      comment.id === id ? { ...comment, pin: { slide: spot.slide, at: spot.at }, quote: copy.editor.slides.slideN(spot.slide) } : comment
    );
  },
  'comments:reply': async (...args) => {
    const comment = {
      id: ++fakeCid,
      docId: 1,
      parentId: args[1],
      quote: '',
      anchor: null,
      pin: null,
      body: args[2],
      author: 'user' as const,
      resolved: false,
      createdAt: Date.now()
    };
    fakeComments.push(comment);

    return comment;
  },
  'comments:resolve': async (...args) => {
    fakeComments.forEach((comment) => comment.id === args[1] && (comment.resolved = args[2]));
  },
  'comments:delete': async (...args) => {
    fakeComments = fakeComments.filter((comment) => comment.id !== args[1] && comment.parentId !== args[1]);
  }
};
