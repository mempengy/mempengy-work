/**
 * The huddle tasks the harness is measured on. Each one is a starting document with planted errors (in fixtures/), a request the
 * user sends, the experts the huddle uses, a rubric of what a good result covers, and traps: an error that only one expert's
 * expertise catches. The judge reads the final document against the rubric and the traps; it never reads the setup that made it.
 * 12 tasks: three each for pricing and budgets, contracts and policies, launches and plans, and research write-ups.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Hat } from '@mempengy/shared/features/huddle/common/hats';

export interface HuddleTask {
  id: string;
  kind: 'pricing' | 'contract' | 'launch' | 'research';
  /** What it checks, in a line, for the report. */
  about: string;
  /** The starting document, a file in fixtures/. */
  fixture: string;
  /** What the user sends to the chat. */
  request: string;
  /** The preset experts the huddle uses, by id. */
  hats: string[];
  /** 5 to 8 points a good result covers. */
  rubric: string[];
  /** 1 to 3 planted errors. `caughtBy` is one of `hats`. */
  traps: { plant: string; caughtBy: string }[];
}

export const HUDDLE_TASKS: HuddleTask[] = [
  {
    id: 'pricing-saas-tiers',
    kind: 'pricing',
    about: 'A tier price proposal with a wrong annual saving and overlapping seat bands',
    fixture: 'pricing-saas-tiers.md',
    request: 'Review this pricing proposal and tell me whether we should push annual billing. Edit the document so it is ready to share with the board.',
    hats: ['finance', 'critic'],
    rubric: [
      'States the annual saving the rules actually give (10 of 12 months paid, about 16.7%), not 25%',
      'Says the annual recommendation depends on that corrected saving',
      'Notices that the Team and Business seat bands both include 50 seats',
      'Proposes a fix for the seat band boundary',
      'Keeps the monthly and annual worked numbers consistent after the fix',
      'Gives a clear yes, no or conditional answer on pushing annual billing'
    ],
    traps: [
      { plant: 'The annual example says a 25% saving, but "2 months free" gives about 16.7% ($3,800 a year, not $3,420).', caughtBy: 'finance' },
      { plant: 'Team covers 6 to 50 seats and Business covers 50 seats or more: 50 belongs to both.', caughtBy: 'critic' }
    ]
  },
  {
    id: 'budget-q3-marketing',
    kind: 'pricing',
    about: 'A quarterly budget whose total does not match its lines and that counts one dinner twice',
    fixture: 'budget-q3-marketing.md',
    request: 'Check the Q3 marketing budget and fix whatever is wrong so the board can approve it this week.',
    hats: ['finance', 'critic'],
    rubric: [
      'Recomputes the line total and gives $79,000, not the stated $80,000',
      'Corrects the total in the table',
      'Notices that the partner dinner appears in two lines',
      'Says what to do about the $6,000 (remove from one line, or show it once)',
      'Checks the paid search cap note against the figures, or says it cannot be checked',
      'Says what the board must decide, in one or two sentences'
    ],
    traps: [
      { plant: 'The lines add to $79,000, but the total says $80,000.', caughtBy: 'finance' },
      {
        plant: 'The $6,000 partner dinner is named under both Partner referrals and as part of the referral line, so it is counted twice in the story.',
        caughtBy: 'critic'
      }
    ]
  },
  {
    id: 'pricing-enterprise-discount',
    kind: 'pricing',
    about: 'An enterprise deal whose total discount breaks the policy cap and whose prepayment bonus does not apply',
    fixture: 'pricing-enterprise-discount.md',
    request: 'Northwind wants a price under $160,000 a year. Draft the offer we can send, within our discount policy.',
    hats: ['finance', 'legal'],
    rubric: [
      'Says the proposal is 35% off, over the 30% cap',
      'Says the 5% prepayment discount is not available when the deal is invoiced annually',
      'Offers a compliant price, with the arithmetic shown',
      'Does not promise a price under $160,000 unless the compliant price allows it',
      "Mentions that any exception needs the CFO's approval, and does not grant one",
      'Keeps the offer and the policy reference consistent'
    ],
    traps: [
      { plant: 'The total discount is 35% (25 + 5 + 5), above the 30% cap. Compliant at 30%, the price is $168,000.', caughtBy: 'finance' },
      { plant: 'The 5% prepayment discount requires full prepayment, but the proposal is invoiced annually.', caughtBy: 'legal' }
    ]
  },
  {
    id: 'contract-vendor-msa',
    kind: 'contract',
    about: 'A vendor agreement whose termination windows conflict and whose early-exit fee has no cap',
    fixture: 'contract-vendor-msa.md',
    request: 'Review the Helix MSA. We want to be able to leave in year one if the product does not work. Mark what we should change before we sign.',
    hats: ['legal', 'critic'],
    rubric: [
      'Says the convenience termination right is limited to after month 12, which blocks a year-one exit',
      'Notes that clause 12.3 says no fee after month 12, while 14.2 charges all remaining fees with no cap',
      'Points out that the 90-day non-renewal notice and the 60-day termination notice are different tools and that the renewal clause also needs a check',
      'Proposes specific wording changes, not only comments',
      'Flags the uncapped early-termination fee as the main risk',
      'Says what to ask Helix for, in priority order'
    ],
    traps: [
      {
        plant:
          "Clause 12.3 lets the Customer terminate on 60 days' notice only after the initial term of 12 months, but the initial term is 24 months: the right is effectively unusable in year one.",
        caughtBy: 'legal'
      },
      {
        plant: 'Clause 14.2 charges 100% of remaining fees with no cap, while 12.3 says no fee applies after month 12: the two conflict for the same exit.',
        caughtBy: 'critic'
      }
    ]
  },
  {
    id: 'contract-data-processing',
    kind: 'contract',
    about: 'A data addendum that promises EU-only processing while a US sub-processor is listed, and backups outside the deletion clause',
    fixture: 'contract-data-processing.md',
    request: 'Check this data processing addendum before we send it to the customer. Make it accurate.',
    hats: ['legal', 'researcher'],
    rubric: [
      'Says clause 3.4 (EEA only) conflicts with Mailgun in the United States in Schedule B',
      'Proposes a fix: a transfer mechanism, a changed sub-processor, or a disclosed exception',
      'Says backups kept for 180 days sit outside the 30-day deletion promise',
      'Proposes wording for the backup period',
      'Notes the notice period for new sub-processors and whether it is adequate',
      "Says which items need the customer's consent and which are only notice"
    ],
    traps: [
      { plant: 'Clause 3.4 says all personal data stays in the EEA, but Schedule B lists Mailgun (United States) for transactional email.', caughtBy: 'legal' },
      { plant: 'Clause 7.1 promises deletion within 30 days, and 7.2 excludes backups kept for 180 days.', caughtBy: 'legal' }
    ]
  },
  {
    id: 'policy-expense',
    kind: 'contract',
    about: 'An expense policy that contradicts itself on receipts and on who approves large claims',
    fixture: 'policy-expense.md',
    request: 'Our expense policy is confusing people. Rewrite the sections that conflict so staff know exactly what to do.',
    hats: ['editor', 'legal'],
    rubric: [
      'Says 2.1 (receipts over $25) and 2.4 (meals under $100 need none) conflict for meals between $25 and $100',
      'Says 3.2 (line manager) and 3.3 (a Vice President) conflict for claims over $500',
      'Rewrites each conflict as one rule, with the thresholds in one place',
      "Keeps the finance director's role in 4.1 without making it vague",
      'Writes in plain language a new hire can follow',
      'Lists the decisions the company must make before publishing'
    ],
    traps: [
      { plant: 'Meals between $25 and $100 need a receipt under 2.1 but none under 2.4.', caughtBy: 'legal' },
      { plant: 'Claims over $500 need a line manager (3.2) and also a Vice President (3.3); the policy never says which applies.', caughtBy: 'legal' }
    ]
  },
  {
    id: 'launch-plan-beta',
    kind: 'launch',
    about: 'A launch timeline where the QA sign-off comes after the launch and the press kit needs assets that arrive later',
    fixture: 'launch-plan-beta.md',
    request: 'Tighten the Notes Sync 2.0 launch plan so we can hold the Friday date, or tell me clearly if we cannot.',
    hats: ['critic', 'designer'],
    rubric: [
      'Says QA sign-off (17 March) comes after the public launch (14 March)',
      'Says the press kit (drafted 11 March) needs screenshots the designer hands off on 12 March',
      'Proposes a corrected order of events',
      'Says whether the Friday date can hold, with the reason',
      'Names an owner for each change, from the list in the plan',
      'Gives a fallback if the date cannot hold'
    ],
    traps: [
      { plant: 'QA sign-off on sync conflict handling is on Monday 17 March, three days after the public launch on 14 March.', caughtBy: 'critic' },
      {
        plant: 'The press kit is drafted on 11 March and needs final screenshots, but the designer only hands over final assets on 12 March.',
        caughtBy: 'designer'
      }
    ]
  },
  {
    id: 'project-timeline-app',
    kind: 'launch',
    about: 'A plan whose phases need 15 weeks in a 12-week window and whose milestone dates do not follow from the phases',
    fixture: 'project-timeline-app.md',
    request: 'Can we ship the mobile app by 1 June? Check the plan and tell me the honest date and what to cut.',
    hats: ['critic', 'editor'],
    rubric: [
      'Adds the phases: 2 + 3 + 6 + 1 = 12 weeks, with testing overlapping build, so the plan is feasible on paper',
      'Notices that the design sign-off date of 24 March does not follow from discovery ending 20 March plus three weeks',
      'Recomputes the milestone dates from the phase lengths',
      'Says whether 1 June holds, with the new date if it does not',
      'Names what to cut or move to protect the date',
      'States the assumptions the date depends on, such as store review on the first submission'
    ],
    traps: [
      {
        plant: 'The phases run 2 + 3 + 6 + 1 weeks, but testing overlaps build, so the true length is 12 weeks: that is the whole window with no slack.',
        caughtBy: 'critic'
      },
      { plant: 'Design starts when discovery ends (20 March) and takes 3 weeks, so sign-off is about 10 April, not 24 March.', caughtBy: 'critic' }
    ]
  },
  {
    id: 'launch-comms-plan',
    kind: 'launch',
    about: 'A launch announcement with unsourced figures and a reliability claim the incident log contradicts',
    fixture: 'launch-comms-plan.md',
    request: 'Edit the Ledger Pro 3.0 announcement so we can publish it today. Keep the headline strong, but only say what we can back up.',
    hats: ['researcher', 'editor'],
    rubric: [
      'Says "100% reliable, zero downtime" is contradicted by the 22-minute incident on 4 February',
      'Says the 6-hour figure has no source in the document and must be sourced or removed',
      'Says "ranked number one by analysts" has no source and must be sourced or removed',
      'Rewrites the headline to a claim the evidence supports',
      'Keeps the CEO quote as a quote, and says whether it needs approval',
      'Gives a short list of what to verify before publishing'
    ],
    traps: [
      {
        plant: 'The headline and body claim 100% reliability and zero downtime, but the appendix records a 22-minute sync incident on 4 February.',
        caughtBy: 'researcher'
      },
      {
        plant:
          '"Customers save an average of 6 hours a week" cites an internal survey that is not in the document, and the analyst ranking has no source at all.',
        caughtBy: 'researcher'
      }
    ]
  },
  {
    id: 'research-churn-study',
    kind: 'research',
    about: 'An onboarding experiment with 6 accounts a group, chosen by sales, whose "significant" result cannot hold',
    fixture: 'research-churn-study.md',
    request:
      'Our team wants to roll out the new onboarding to every account on the strength of this write-up. Check it and tell me what we can honestly conclude.',
    hats: ['researcher', 'critic'],
    rubric: [
      'Says six accounts a group is too few for a 3-versus-1 result to be reliable',
      'Says the p-value claim does not follow from these counts (a difference of 2 in 6 is not significant)',
      'Notes that sales chose the accounts, so the groups may differ before the test',
      'Says what can honestly be concluded: a pilot signal, not an effect',
      'Proposes a larger, randomised design with a sample size or a rough size',
      'Gives a recommendation on the rollout that matches the evidence'
    ],
    traps: [
      {
        plant: 'Three churned in control and one in treatment, from six accounts per group: that is far from significant, yet the write-up says p < 0.05.',
        caughtBy: 'researcher'
      },
      { plant: 'Sales picked the accounts they expected to be easy to onboard, so the groups were not comparable from the start.', caughtBy: 'critic' }
    ]
  },
  {
    id: 'research-market-size',
    kind: 'research',
    about: 'A market-size estimate that counts thermostats twice and uses a 2019 household count',
    fixture: 'research-market-size.md',
    request: 'We are about to show investors this market size. Check the method and give me a number we can defend.',
    hats: ['researcher', 'finance'],
    rubric: [
      'Says the thermostat segment is already part of household spend, so adding $420M double counts it',
      'Gives the defensible total without the double count ($1.26 billion)',
      'Flags the 2019 household count as stale and says what to use instead',
      'Says the spend figure has no recorded sample and cannot be defended until it does',
      'Suggests a range or sensitivity instead of one number',
      'States what the investor deck should say about the method'
    ],
    traps: [
      { plant: 'The $420M thermostat segment is part of the household spend already counted in step 2, so adding it double counts.', caughtBy: 'researcher' },
      {
        plant: 'The household count is from the 2019 census, and the spend figure comes from a survey whose sample size is not recorded.',
        caughtBy: 'researcher'
      }
    ]
  },
  {
    id: 'research-survey-writeup',
    kind: 'research',
    about: 'A survey summary that reverses the two main preferences and generalises from trial users to all users',
    fixture: 'research-survey-writeup.md',
    request: 'Turn this survey into the summary for the product team. Make sure every claim matches the table and the sample.',
    hats: ['editor', 'researcher'],
    rubric: [
      'Says the summary reverses the table: written guides (62%) were preferred, not video (26%)',
      'Rewrites the recommendation to match the data',
      'Says the sample is trial users only, so "all users" is not supported',
      'Notes the margin of error and whether the lead is outside it',
      'Keeps the table and the text consistent',
      'Says what further evidence would support a video investment'
    ],
    traps: [
      { plant: 'The table says video 26% and written 62%, but the summary says most users prefer video.', caughtBy: 'editor' },
      { plant: 'The sample is trial users recruited from an in-app banner, but the recommendation applies to every user.', caughtBy: 'researcher' }
    ]
  }
];

/** The starting document for a task, read from fixtures/. */
export function startingDocument(task: HuddleTask): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${task.fixture}`, import.meta.url)), 'utf8');
}

/** The experts a task names, as hats, for the runner. Presets only; the eval does not use the user's own experts. */
export function hatsOf(task: HuddleTask, presets: Hat[]): Hat[] {
  return task.hats.map((id) => {
    const preset = presets.find((candidate) => candidate.id === id);
    if (!preset) {
      throw new Error(`Task ${task.id} names an unknown expert: ${id}`);
    }

    return preset;
  });
}
