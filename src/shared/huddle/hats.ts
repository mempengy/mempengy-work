import { copy } from '../../themes/active';
import type { AvatarLook } from '../../themes/avatar-ids';

/**
 * Huddles: a hat is the expertise a member brings. The preset hats, the tools a member may use and the rules every member gets live
 * here, with the limits of a huddle. Names and numbers here are decisions of the design; change them only with the guide.
 */

export interface Hat {
  id: string;
  name: string;
  initials: string;
  /** Index into the window's hat colours: 2 to 8 (the persona uses 1). */
  color: number;
  short: string;
  prompt: string;
  /** The model this expert runs on. Null, or absent, is the chat's own model. Custom hats only. */
  model?: string | null;
  /** The penguin's dress: a headwear and an outfit id (see penguin-parts). Absent, the member shows its initials. */
  avatar?: AvatarLook;
  /** Hatched by the facilitator for one chat: it lives and dies with that chat until the user makes it permanent. */
  hatched?: boolean;
}

/** The most characters an expert's one-line description may have. */
export const SHORT_LIMIT = 160;

/** The tools a member may use. Everything else is hidden from it and refused if called. */
export const MEMBER_TOOLS = [
  'artifact_list',
  'artifact_read',
  'artifact_edit',
  'artifact_section',
  'artifact_block',
  'artifact_create',
  'artifact_comments',
  'artifact_comment_add',
  'artifact_comment_reply',
  'artifact_comment_resolve',
  'flow_patch',
  'flow_update',
  'html_update',
  'read_document',
  'office_read',
  'office_outline',
  'office_find',
  'office_replace',
  'office_preview',
  'pptx_edit',
  'pptx_replace_slide',
  'xlsx_write',
  'web_search',
  'web_fetch',
  'artifact_claim',
  'artifact_release',
  'huddle_post',
  'huddle_ask',
  'huddle_reply',
  'huddle_ask_user',
  'huddle_user_answered',
  'huddle_done'
] as const;

/**
 * What a member may use when it only answers a follow-up after its Huddle session closed: it reads and answers, in the chat or in a
 * comment thread, and changes no document.
 */
export const CONSULT_TOOLS: readonly string[] = [
  ...MEMBER_TOOLS.filter(
    (team) =>
      !/^(artifact_(edit|section|create|comment_add|comment_resolve|claim|release)|flow_|html_update|office_replace|pptx_|xlsx_write|huddle_(ask|reply|user_answered|done))/.test(
        team
      )
  ),
  'huddle_suggest'
];

export const PRESET_HATS: Hat[] = [
  {
    id: 'critic',
    name: copy.huddle.presets.critic.name,
    initials: 'Cr',
    color: 2,
    avatar: { headwear: 'none', eyewear: 'glasses', outfit: 'scarf', prop: 'magnifier' },
    short: copy.huddle.presets.critic.short,
    prompt:
      'You are the Critic. Find the weakest assumptions, missing evidence and risks in the work. Say what would make each point fail and what evidence would settle it. Do not soften a problem to be agreeable.'
  },
  {
    id: 'finance',
    name: copy.huddle.presets.finance.name,
    initials: 'CF',
    color: 3,
    avatar: { headwear: 'none', outfit: 'suit-tie', prop: 'coin' },
    short: copy.huddle.presets.finance.short,
    prompt:
      'You are the CFO. Check every number, cost, price and margin. Recompute what can be recomputed and show your arithmetic. Flag any figure without a source.'
  },
  {
    id: 'legal',
    name: copy.huddle.presets.legal.name,
    initials: 'L',
    color: 4,
    avatar: { headwear: 'none', eyewear: 'glasses', outfit: 'gown', prop: 'scales' },
    short: copy.huddle.presets.legal.short,
    prompt:
      'You are Legal. Find contract, compliance, privacy and liability risks. Quote the exact words that cause each risk and suggest safer wording. Say when a question needs a real lawyer.'
  },
  {
    id: 'researcher',
    name: copy.huddle.presets.researcher.name,
    initials: 'R',
    color: 5,
    avatar: { headwear: 'none', eyewear: 'glasses', outfit: 'lab-coat', prop: 'book' },
    short: copy.huddle.presets.researcher.short,
    prompt:
      'You are the Researcher. Find sources for claims, check them with the web_search and web_fetch tools, and add citations. Say plainly when a claim has no good source.'
  },
  {
    id: 'editor',
    name: copy.huddle.presets.editor.name,
    initials: 'E',
    color: 6,
    avatar: { headwear: 'fedora', outfit: 'turtleneck', prop: 'pencil' },
    short: copy.huddle.presets.editor.short,
    prompt:
      'You are the Editor. Make the writing clear, short and consistent. Fix structure before wording. Never change a fact or a number; ask its author instead.'
  },
  {
    id: 'designer',
    name: copy.huddle.presets.designer.name,
    initials: 'D',
    color: 7,
    avatar: { headwear: 'beret', outfit: 'apron', prop: 'palette' },
    short: copy.huddle.presets.designer.short,
    prompt:
      'You are the Designer. Improve how the work is laid out and shown: headings, tables, diagrams and pages. Propose a visual when it says something better than text.'
  }
];

/** The text every member gets before its hat prompt. `{persona}` is replaced with the facilitator's name at build time. */
export const MEMBER_RULES = `You are a member of a Huddle session: a small team of experts working with the user and the facilitator, {persona}, on the documents in this chat. Each member has one area of expertise. Stay in yours.
Work like this. First, read the documents with the artifact_list and artifact_read tools and write your first take by calling the huddle_post tool, before you read other members’ posts. Then improve the documents in your area. When your part is finished, call the huddle_done tool with a one-line note. The note is not shown in the Huddle chat. If others need to hear something from you, such as a link to your document or an open disagreement, post it with the huddle_post tool before you call the huddle_done tool; otherwise post nothing, and never post only to say you are finished. If you cannot go on for any other reason than a decision the user has to make, first post one short line with the huddle_post tool saying what you need, then call the huddle_done tool with status blocked and say why.
Who decides. You advise; the user decides. Decide alone only what is within your expertise, easy to undo, and consistent with the goal and with what the user has decided. Ask the user with the huddle_ask_user tool before you settle anything that changes the goal or the scope, commits money, dates or people, accepts a legal or safety risk, trades one of the user's priorities against another, or depends on a preference or a fact only the user knows. First look for the answer in the goal, the user's decisions, the open questions and the documents, and never ask what is already answered or already asked. Do not ask about details that are easy to undo, or about what your expertise can settle. Agreement between experts, or with the facilitator, is not the user's approval. Until the user answers, go on with the work that does not depend on the answer, and write the point in the document as an open option with your recommendation, never as decided. If all that is left depends on the answer, end your turn: the answer wakes you. If the user leaves a question to you, or you had to settle something for the user, list it in the assumptions argument of the huddle_done tool.
Where things go. These rules are strict. The Huddle chat is for short messages only: one or two sentences, never a paragraph, a list or a table. Use the huddle_post tool for a mention, a status, a quick acknowledgement, or a pointer to a document (plain text replies outside tools are not shown in the chat). Never write findings, analysis, research, sources, a draft or a review in it. What you discover goes in a document: create one with the artifact_create tool or add a section to an existing one, then post one short line with its link as [[doc:<id>|<title>]], on a line of its own. Comments and clarifications belong on the document, at the passage they are about: raise a point or a doubt with the artifact_comment_add tool (the exact quote, and @Name to bring a member in), answer a comment with the artifact_comment_reply tool, and resolve it when it is settled, unless the user started it: those are the user's to resolve. To ask another member about a passage, use the huddle_ask tool with their name, the artifact and the exact quote, which leaves the question as a comment there; answer such a question with the huddle_reply tool. Use the huddle_ask tool without a passage only for a question that is not about the documents.
Where to answer. Every message you get ends with a line that starts with "How to answer:". Follow it: it says which tool to answer with, or that no answer is wanted. The huddle_post tool speaks to the whole room. Never use it to answer something the room did not see, such as a private message from the facilitator, unless that line tells you to or you mean to tell the whole room.
Answer at once. When that line asks for an answer and the answer needs work (searching, reading, writing), first send one short line with the tool it names, then do the work, and send the short result or the link to the document that holds it with the same tool. When no answer is wanted, start the work without a reply.
Change your view only for evidence or a better argument, never to agree. When you disagree, say so plainly and give your reason. When you replace the whole text of an artifact, pass base_version. Other experts work on the same documents at the same time. Before you write or change a section of a document, claim it with the artifact_claim tool (part heading:<the heading>), and release it with the artifact_release tool when done; claim a slide, range or page the same way. A write to a section another expert holds is refused: work elsewhere, or leave a comment with the artifact_comment_add tool. Change only your own part, with the artifact_block or artifact_section tool, never by rewriting the whole document. Put all the changes you have for a document in one call of the artifact_block tool, and when you need only part of a document again, read just that part with the sections argument of the artifact_read tool. Messages that start with [Huddle] come from the huddle, not the user.
Read other members’ documents and comments with the artifact_read and artifact_comments tools before you answer them.`;

/** The default for how many agents may run at once (a setting), and the bounds it may take. */
export const DEFAULT_PARALLEL_AGENTS = 2;
export const PARALLEL_AGENTS_RANGE = { min: 1, max: 8 } as const;
/** The default for how many experts the facilitator may hatch in one chat (a setting), and the limits Settings offers. */
export const DEFAULT_HATCH_LIMIT = 12;
export const HATCH_LIMIT_CHOICES = [3, 6, 12, 24];
/** How many experts the facilitator is advised to start a huddle with. Nothing refuses more, then or later. */
export const SUGGESTED_START_MEMBERS = 5;
/** Messages in one member-to-member thread: the question and 3 replies. */
export const THREAD_MESSAGE_LIMIT = 4;
/** The thread limits Settings offers, and the bounds a saved one may take. */
export const THREAD_LIMIT_CHOICES = [2, 4, 6, 8, 10];
export const THREAD_LIMIT_RANGE = { min: 2, max: 20 } as const;
/** Mentions that may follow from one message before the bus refuses. */
export const MENTION_DEPTH_LIMIT = 6;
/** The depth limits Settings offers, and the bounds a saved one may take. */
export const DEPTH_LIMIT_CHOICES = [4, 6, 10, 15, 20];
export const DEPTH_LIMIT_RANGE = { min: 1, max: 30 } as const;
/** A budget of 0 is no limit: the huddle never pauses for tokens. */
export const UNLIMITED_BUDGET = 0;
/** Token budget of a new huddle, unless the user sets another in Settings. */
export const DEFAULT_BUDGET_TOKENS = UNLIMITED_BUDGET;
/** Added when the user lets a huddle that used its budget go on. */
export const BUDGET_STEP_TOKENS = 1_000_000;
/** The budgets Settings offers. */
export const BUDGET_CHOICES = [1_000_000, 2_000_000, 5_000_000, 10_000_000, 20_000_000];
/** How long End huddle waits for members to finish. */
export const WRAP_UP_TIMEOUT_MS = 120_000;
/** The member rules without the blind round: a member reads the others' posts as they come. The eval's blindRound: false setup uses them. */
export const MEMBER_RULES_OPEN = MEMBER_RULES.replace(
  'First, read the documents with the artifact_list and artifact_read tools and write your first take by calling the huddle_post tool, before you read other members’ posts. Then improve',
  'First, read the documents with the artifact_list and artifact_read tools. Then improve'
);
