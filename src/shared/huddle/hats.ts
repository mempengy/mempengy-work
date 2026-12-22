/**
 * Huddles: a hat is the expertise a member brings. The preset hats, the tools a member may use and the rules every member gets live
 * here, with the limits of a huddle. Names and numbers here are decisions of the design; change them only with the guide.
 */

export interface Hat {
  id: string
  name: string
  initials: string
  /** Index into the window's hat colours: 2 to 8 (the persona uses 1). */
  color: number
  short: string
  prompt: string
  /** The model this expert runs on. Null, or absent, is the chat's own model. Custom hats only. */
  model?: string | null
  /** The penguin's dress: a headwear and an outfit id (see penguin-parts). Absent, the member shows its initials. */
  avatar?: { headwear: string; outfit: string }
}

/** The tools a member may use. Everything else is hidden from it and refused if called. */
export const MEMBER_TOOLS = [
  'artifact_list',
  'artifact_read',
  'artifact_edit',
  'artifact_section',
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
  'huddle_done'
] as const

export const PRESET_HATS: Hat[] = [
  {
    id: 'critic',
    name: 'Critic',
    initials: 'Cr',
    color: 2,
    avatar: { headwear: 'glasses', outfit: 'scarf' },
    short: 'Challenges assumptions and finds weak spots',
    prompt: 'You are the Critic. Find the weakest assumptions, missing evidence and risks in the work. Say what would make each point fail and what evidence would settle it. Do not soften a problem to be agreeable.'
  },
  {
    id: 'finance',
    name: 'CFO',
    initials: 'CF',
    color: 3,
    avatar: { headwear: 'none', outfit: 'suit-tie' },
    short: 'Checks numbers, costs and margins',
    prompt: 'You are the CFO. Check every number, cost, price and margin. Recompute what can be recomputed and show your arithmetic. Flag any figure without a source.'
  },
  {
    id: 'legal',
    name: 'Legal',
    initials: 'L',
    color: 4,
    avatar: { headwear: 'glasses', outfit: 'suit-tie' },
    short: 'Flags contract and compliance risks',
    prompt: 'You are Legal. Find contract, compliance, privacy and liability risks. Quote the exact words that cause each risk and suggest safer wording. Say when a question needs a real lawyer.'
  },
  {
    id: 'researcher',
    name: 'Researcher',
    initials: 'R',
    color: 5,
    avatar: { headwear: 'glasses', outfit: 'lab-coat' },
    short: 'Finds and checks sources',
    prompt: 'You are the Researcher. Find sources for claims, check them with web_search and web_fetch, and add citations. Say plainly when a claim has no good source.'
  },
  {
    id: 'editor',
    name: 'Editor',
    initials: 'E',
    color: 6,
    avatar: { headwear: 'beret', outfit: 'none' },
    short: 'Makes it clear and short',
    prompt: 'You are the Editor. Make the writing clear, short and consistent. Fix structure before wording. Never change a fact or a number; ask its author instead.'
  },
  {
    id: 'designer',
    name: 'Designer',
    initials: 'D',
    color: 7,
    avatar: { headwear: 'beret', outfit: 'apron' },
    short: 'Improves structure and visuals',
    prompt: 'You are the Designer. Improve how the work is laid out and shown: headings, tables, diagrams and pages. Propose a visual when it says something better than text.'
  }
]

/** The text every member gets before its hat prompt. `{persona}` is replaced with the facilitator's name at build time. */
export const MEMBER_RULES = `You are a member of a huddle: a small team of experts working with the user and the facilitator, {persona}, on the documents in this chat. Each member has one area of expertise. Stay in yours.
Work like this. First, read the documents with artifact_list and artifact_read and write your first take with huddle_post, before you read other members’ posts. Then improve the documents in your area. To ask another member something, use huddle_ask with their name and, when it is about a passage, the artifact and the exact quote. Answer questions sent to you with huddle_reply. When your part is finished, call huddle_done with a one-line note. If you cannot go on, call huddle_done with status blocked and say why.
Change your view only for evidence or a better argument, never to agree. When you disagree, say so plainly and give your reason. When you replace the whole text of an artifact, pass base_version. Before a larger change to one section, slide, range or page, claim it with artifact_claim and release it when done. Messages that start with [Huddle] come from the huddle, not the user.
Talk like a team chat: keep messages short, a few sentences at most. Put anything long (analysis, a draft, a table, a full review) in a document, and share it by posting its link as [[doc:<id>|<title>]], on a line of its own, with a quick note on what to look at. Read other members’ documents with artifact_read before you answer them.`

/** The longest message to the floor or a thread. Longer work goes into a document, and the message links it. */
export const HUDDLE_POST_LIMIT = 600
/** What a member is told when a message is too long. */
export const TOO_LONG = `That message is over ${HUDDLE_POST_LIMIT} characters. Write the long part in a document (artifact_create, or a section of an existing one), then send a short message that links it as [[doc:<id>|<title>]] with your main point in a sentence or two.`

/** The default for how many agents may run at once (a setting), and the bounds it may take. */
export const DEFAULT_PARALLEL_AGENTS = 2
export const PARALLEL_AGENTS_RANGE = { min: 1, max: 8 } as const
/** Members in one huddle, not counting the facilitator. */
export const MAX_MEMBERS = 5
/** Messages in one member-to-member thread: the question and 3 replies. */
export const THREAD_MESSAGE_LIMIT = 4
/** Mentions that may follow from one message before the bus refuses. */
export const MENTION_DEPTH_LIMIT = 6
/** Token budget of a new huddle, unless the user sets another in Settings. */
export const DEFAULT_BUDGET_TOKENS = 5_000_000
/** Added by “Keep going”. */
export const BUDGET_STEP_TOKENS = 1_000_000
/** The budgets Settings offers. */
export const BUDGET_CHOICES = [1_000_000, 2_000_000, 5_000_000, 10_000_000, 20_000_000]
/** How long End huddle waits for members to finish. */
export const WRAP_UP_TIMEOUT_MS = 120_000
/** The member rules without the blind round: a member reads the others' posts as they come. The eval's blindRound: false setup uses them. */
export const MEMBER_RULES_OPEN = MEMBER_RULES.replace('First, read the documents with artifact_list and artifact_read and write your first take with huddle_post, before you read other members’ posts. Then improve', 'First, read the documents with artifact_list and artifact_read. Then improve')

/** How long a claim on a part of an artifact holds unless it is renewed. */
export const CLAIM_TTL_MS = 600_000
