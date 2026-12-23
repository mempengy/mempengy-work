import type { AvatarLook, EyewearId, HeadwearId, OutfitId, PropId } from '../../themes/avatar-ids';

/**
 * How an expert is dressed without anyone choosing: its field lists the parts that suit it, and of those combinations it takes the one
 * that shares least with the experts already there. Nothing is random, so the same input always gives the same look.
 */

export const FIELD_IDS = [
  'engineering',
  'data',
  'security',
  'infrastructure',
  'building',
  'science',
  'health',
  'research',
  'teaching',
  'finance',
  'law',
  'leadership',
  'product',
  'design',
  'writing',
  'marketing',
  'support',
  'language',
  'cooking',
  'nature',
  'media',
  'music',
  'sport',
  'games',
  'critique',
  'general'
] as const;
export type FieldId = (typeof FIELD_IDS)[number];

interface Field {
  headwear: HeadwearId[];
  eyewear: EyewearId[];
  outfit: OutfitId[];
  prop: PropId[];
  /** Word beginnings that point to this field. One that starts with `=`, or is under four letters, must be the whole word. */
  words: string;
}

export const FIELDS: Record<FieldId, Field> = {
  engineering: {
    headwear: ['cap', 'beanie', 'headset', 'none'],
    eyewear: ['none', 'glasses'],
    outfit: ['hoodie', 'badge', 'none'],
    prop: ['laptop'],
    words: 'engineer developer software code frontend backend programmer api architect web app mobile'
  },
  // oxlint-disable-next-line id-denylist -- the id of a field, not a variable
  data: {
    headwear: ['none', 'beanie', 'grad-cap'],
    eyewear: ['glasses', 'none'],
    outfit: ['turtleneck', 'badge', 'hoodie'],
    prop: ['chart', 'database'],
    words: 'data analyst analytics statistic metric sql database dashboard forecasting machine'
  },
  security: {
    headwear: ['fedora', 'cap', 'beanie'],
    eyewear: ['shades'],
    outfit: ['turtleneck', 'hoodie', 'none'],
    prop: ['shield'],
    words: 'security privacy threat pentest fraud cyber safety'
  },
  infrastructure: {
    headwear: ['hard-hat', 'cap'],
    eyewear: ['none', 'goggles'],
    outfit: ['tool-belt', 'hi-vis'],
    prop: ['database', 'wrench'],
    words: 'infrastructure devops cloud reliability platform network sre operations'
  },
  building: {
    headwear: ['hard-hat'],
    eyewear: ['none', 'goggles'],
    outfit: ['hi-vis', 'overalls', 'tool-belt'],
    prop: ['wrench', 'clipboard'],
    words: 'construction builder civil structural mechanical electric plumb manufactur repair mechanic'
  },
  science: {
    headwear: ['none', 'medic-cap'],
    eyewear: ['goggles', 'glasses'],
    outfit: ['lab-coat'],
    prop: ['flask'],
    words: 'scien chemi biochem biolog bioinf physic lab protein genom experiment'
  },
  health: {
    headwear: ['medic-cap', 'none'],
    eyewear: ['none', 'glasses'],
    outfit: ['stethoscope', 'lab-coat'],
    prop: ['heart', 'clipboard'],
    words: 'health doctor medic nurse clinic patient nutrition therap pharma psycholog'
  },
  research: {
    headwear: ['fedora', 'none', 'grad-cap'],
    eyewear: ['monocle', 'glasses'],
    outfit: ['scarf', 'turtleneck'],
    prop: ['magnifier', 'book'],
    words: 'research investigat fact source evidence librarian historian detective audit'
  },
  teaching: {
    headwear: ['grad-cap'],
    eyewear: ['glasses', 'none'],
    outfit: ['bow-tie', 'gown', 'scarf'],
    prop: ['book'],
    words: 'teach tutor professor education curriculum lesson academic coach trainer learning'
  },
  finance: {
    headwear: ['none', 'fedora'],
    eyewear: ['none', 'glasses', 'monocle'],
    outfit: ['suit-tie', 'bow-tie'],
    prop: ['coin', 'chart'],
    words: 'financ account tax budget cfo invest pricing economist bank cost'
  },
  law: {
    headwear: ['none', 'grad-cap'],
    eyewear: ['glasses', 'none'],
    outfit: ['gown', 'suit-tie'],
    prop: ['scales'],
    words: 'law legal lawyer contract complian regulat policy patent attorney'
  },
  leadership: {
    headwear: ['crown', 'none'],
    eyewear: ['none'],
    outfit: ['suit-tie', 'medal'],
    prop: ['briefcase'],
    words: 'ceo chief strateg founder executive director business consultant'
  },
  product: {
    headwear: ['none', 'cap', 'headset'],
    eyewear: ['none', 'glasses'],
    outfit: ['badge', 'turtleneck'],
    prop: ['clipboard', 'clock'],
    words: 'product project manager planner scrum roadmap schedul program logistic event'
  },
  design: {
    headwear: ['beret'],
    eyewear: ['none', 'glasses'],
    outfit: ['turtleneck', 'scarf', 'apron'],
    prop: ['palette', 'pencil'],
    words: 'design illustrat artist ux ui brand visual layout architect typograph'
  },
  writing: {
    headwear: ['beret', 'none'],
    eyewear: ['glasses', 'none'],
    outfit: ['scarf', 'turtleneck'],
    prop: ['pencil', 'book'],
    words: 'writ editor copy journalis author content proofread story blog'
  },
  marketing: {
    headwear: ['cap', 'none'],
    eyewear: ['shades', 'none'],
    outfit: ['bow-tie', 'badge', 'scarf'],
    prop: ['megaphone'],
    words: 'market growth seo advert campaign social sales promot pr'
  },
  support: {
    headwear: ['headset'],
    eyewear: ['none', 'glasses'],
    outfit: ['badge', 'none'],
    prop: ['speech', 'heart'],
    words: 'support customer service community success help hr recruit people'
  },
  language: {
    headwear: ['fedora', 'sun-hat', 'none'],
    eyewear: ['none', 'glasses'],
    outfit: ['scarf'],
    prop: ['globe', 'speech'],
    words: 'translat language locali linguist international travel geograph culture'
  },
  cooking: {
    headwear: ['chef-hat'],
    eyewear: ['none', 'glasses'],
    outfit: ['apron', 'scarf', 'bow-tie'],
    prop: ['pot', 'book'],
    words: 'chef =cook cooking cookery recipe food baker restaurant culinary menu'
  },
  nature: {
    headwear: ['sun-hat'],
    eyewear: ['none', 'glasses'],
    outfit: ['overalls', 'apron'],
    prop: ['plant'],
    words: 'garden farm plant climate environment sustainab ecolog agricultur energy'
  },
  media: {
    headwear: ['cap', 'beret'],
    eyewear: ['none', 'shades'],
    outfit: ['turtleneck', 'scarf'],
    prop: ['camera'],
    words: 'photo video film media cinema director'
  },
  music: {
    headwear: ['headset', 'beanie'],
    eyewear: ['shades', 'none'],
    outfit: ['bow-tie', 'turtleneck'],
    prop: ['note'],
    words: 'music audio sound compos podcast song'
  },
  sport: {
    headwear: ['cap', 'beanie'],
    eyewear: ['none', 'shades'],
    outfit: ['medal', 'hoodie'],
    prop: ['clock', 'clipboard'],
    words: 'sport fitness athlet running gym workout'
  },
  games: {
    headwear: ['wizard-hat'],
    eyewear: ['none', 'glasses'],
    outfit: ['scarf', 'none'],
    prop: ['book', 'speech'],
    words: 'game dungeon puzzle fantasy worldbuild magic prompt brainstorm creative'
  },
  critique: {
    headwear: ['none', 'crown'],
    eyewear: ['monocle', 'glasses'],
    outfit: ['scarf', 'bow-tie'],
    prop: ['clipboard', 'magnifier'],
    words: 'critic review skeptic quality qa test devil risk'
  },
  general: {
    headwear: ['beanie', 'cap', 'sun-hat', 'none'],
    eyewear: ['none', 'glasses'],
    outfit: ['scarf', 'bow-tie', 'badge'],
    prop: ['clipboard', 'speech', 'book'],
    words: ''
  }
};

/** Words that many jobs share. They count for less, so a civil engineer is a builder before an engineer. */
const BROAD_WORDS = new Set([
  'engineer',
  'architect',
  'design',
  'director',
  'product',
  'program',
  'coach',
  'content',
  'business',
  'operations',
  'community',
  'creative',
  'review'
]);

const splitWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

function matches(word: string, stem: string): boolean {
  if (stem.startsWith('=')) {
    return word === stem.slice(1);
  }

  return stem.length < 4 ? word === stem : word.startsWith(stem);
}

/**
 * The field of a job read from its words, for an expert nobody named a field for. Only English words are listed. On a tie, the field
 * of the name's last word wins, since a job title usually ends with the job.
 */
export function guessField(name: string, description = ''): FieldId {
  const nameWords = splitWords(name);
  const spoken = [...nameWords, ...splitWords(description)];
  const lastWord = nameWords.at(-1) ?? '';
  let best: FieldId = 'general';
  let bestScore = 0;
  let isBestLast = false;
  for (const field of FIELD_IDS) {
    const stems = FIELDS[field].words.split(' ').filter(Boolean);
    const score = stems.filter((stem) => spoken.some((word) => matches(word, stem))).reduce((sum, stem) => sum + (BROAD_WORDS.has(stem) ? 1 : 2), 0);
    const isLast = stems.some((stem) => matches(lastWord, stem));
    if (score > bestScore || (score === bestScore && score > 0 && isLast && !isBestLast)) {
      best = field;
      bestScore = score;
      isBestLast = isLast;
    }
  }

  return best;
}

const SLOTS = ['headwear', 'eyewear', 'outfit', 'prop'] as const;

const hashText = (text: string): number => [...text].reduce((hash, letter) => Math.imul(hash ^ letter.codePointAt(0)!, 16777619) >>> 0, 2166136261);

/** How close a look is to the ones taken: a point for each part shared, and far more for a twin. */
function likeness(look: Required<AvatarLook>, taken: AvatarLook[]): number {
  return taken.reduce((total, other) => {
    const shared = SLOTS.filter((slot) => look[slot] === other[slot] && look[slot] !== 'none').length;
    const isTwin = SLOTS.every((slot) => look[slot] === (other[slot] ?? 'none'));

    return total + shared + (isTwin ? 100 : 0);
  }, 0);
}

/** Of the field's looks, the one that shares least with those taken. The name settles ties; `roll` asks for another of the equals. */
export function pickLook(field: FieldId, name: string, taken: AvatarLook[] = [], roll = 0): Required<AvatarLook> {
  const parts = FIELDS[field];
  const looks = parts.headwear.flatMap((headwear) =>
    parts.eyewear.flatMap((eyewear) => parts.outfit.flatMap((outfit) => parts.prop.map((prop) => ({ headwear, eyewear, outfit, prop }))))
  );
  const ranked = looks
    .map((look) => ({ look, likeness: likeness(look, taken), order: hashText(`${name}|${roll}|${Object.values(look).join()}`) }))
    .sort((first, second) => first.likeness - second.likeness || first.order - second.order);

  return ranked[0].look;
}
