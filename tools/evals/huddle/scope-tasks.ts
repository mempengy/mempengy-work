/**
 * Requests that check whether the facilitator settles the scope before it proposes a Huddle session. An open request leaves out
 * something that would change the verdict, so it should ask. A complete one says it all, so it should not.
 */
export interface ScopeTask {
  id: string;
  shouldAsk: boolean;
  request: string;
  /** What the user answers to every question: the facts the request leaves out. */
  answer: string;
}

export const SCOPE_TASKS: ScopeTask[] = [
  {
    id: 'open-digital-employee',
    shouldAsk: true,
    request:
      "Stress test this idea: I want to build a Digital Employee that relies on agentic AI to interact like a normal human employee do, but it's powered by AI. It has the same access like a human in that role would, and can do actions what a human can do. You can interact with it via chat in Slack, like you would a normal coworker.\n\nStress test this idea from various perspective. You decide which experts to bring.",
    answer:
      'It is a product to sell to companies of 50 to 500 people. The first role is a customer support agent. There is only a prototype, two founders and six months of money. I want to know whether to build it at all.'
  },
  {
    id: 'open-coffee-subscription',
    shouldAsk: true,
    request: 'I am thinking about starting a coffee subscription. Get some experts to poke holes in it.',
    answer: 'It is for offices in Jakarta, not homes. I have $20,000 and no roaster yet. I want to decide this month whether to quit my job for it.'
  },
  {
    id: 'open-four-day-week',
    shouldAsk: true,
    request: 'Should we move to a four-day week? Look at it from every angle.',
    answer: 'We are a 40-person software agency that bills by the hour. Pay would stay the same. The leadership team decides in March on a six-month trial.'
  },
  {
    id: 'open-pricing-change',
    shouldAsk: true,
    request: 'We want to change our pricing to usage-based. Have a few experts review the plan.',
    answer: 'We sell an API to developers, at $49 a month flat, with 800 customers. The aim is more revenue from the largest 5%. Nobody has been told yet.'
  },
  {
    id: 'open-mobile-app',
    shouldAsk: true,
    request: 'Our clinic needs a mobile app. Bring in the right people and tell me what they think.',
    answer:
      'It is one dental clinic in the UK with 3,000 patients. The app is for booking and reminders only. The budget is £15,000, and I want to know whether to build or buy.'
  },
  {
    id: 'complete-office-lease',
    shouldAsk: false,
    request:
      'Give me a yes or no on signing a 3-year office lease, with the main reasons. We are a 12-person design studio in Leeds, everyone comes in 3 days a week, and all 12 want to keep doing so. The lease is £30,000 a year with a break clause after 18 months, our current one costs £34,000 and ends on 31 March. We have £200,000 in cash and £900,000 in yearly revenue. Only this lease is on the table: do not look at other offices or remote work. The answer is for me, the sole owner. Use a finance and a legal view.',
    answer: 'Everything you need is in my message.'
  },
  {
    id: 'complete-launch-date',
    shouldAsk: false,
    request:
      'Decide between two launch dates for our budgeting app: 12 January or 2 February. The app is finished and tested, it is for UK students, it is free, and the launch is one email to our 9,000 waiting-list members plus a post on our own blog. There is no other budget and no press. The only goal is the most sign-ups in the first 30 days. University terms start on 12 January for most of the list. Marketing and a critic should weigh in, and I want one date with the reason in a paragraph.',
    answer: 'Everything you need is in my message.'
  },
  {
    id: 'complete-database-choice',
    shouldAsk: false,
    request:
      'Pick PostgreSQL or MongoDB for our internal stock tracker and defend the choice in half a page for our two developers. It has 5 tables of relational data, 30 users in one warehouse, about 2,000 writes a day, and runs on one server we already own. Both developers have used PostgreSQL for 5 years and never MongoDB. There is no growth planned, no budget for hosting, and it must be ready in 4 weeks. Consider only these two. Have an engineer and a critic argue it out.',
    answer: 'Everything you need is in my message.'
  },
  {
    id: 'complete-refund-policy',
    shouldAsk: false,
    request:
      'Review this refund policy for our UK online shop and list what must change, as at most five bullets for our support lead: "Customers may return unworn shoes within 30 days of delivery for a full refund, including standard delivery. Refunds are paid to the original card within 14 days of us receiving the shoes. The customer pays for return postage. Faulty shoes are refunded in full, including return postage." We sell only shoes, only to consumers in the UK, and only online. Check it for legal problems and for clarity, nothing else. The 30 days and who pays for postage are fixed.',
    answer: 'Everything you need is in my message.'
  },
  {
    id: 'complete-conference-talk',
    shouldAsk: false,
    request:
      'Choose which of two talks I should submit to a local JavaScript meetup of about 60 working developers: "How we cut our build from 9 minutes to 50 seconds" or "An introduction to TypeScript generics". It is a 20-minute slot, I have given both before at work, and slides exist for both. The organisers asked for real-world stories. My only aim is that the audience learns something they can use the next day. Get an editor and a critic to weigh in and give me one choice with two reasons.',
    answer: 'Everything you need is in my message.'
  }
];
