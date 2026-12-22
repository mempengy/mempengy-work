/**
 * Scores decks made from the prompts in evals/deck-prompts.json. Make each deck in the app, download it as <id>.pptx into one folder,
 * then run: npx tsx scripts/score-decks.ts <folder>
 * The score counts layout faults and variety. Judge the look yourself (or with a model) from the slides.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { checkLayout } from '../src/main/agent/office/deck-check';
import prompts from '../evals/deck-prompts.json';

async function main() {
  const dir = process.argv[2];
  if (!dir) {
    throw new Error('Usage: npx tsx scripts/score-decks.ts <folder of .pptx files>');
  }

  const scores: number[] = [];
  for (const { id, prompt } of prompts) {
    const path = join(dir, `${id}.pptx`);
    if (!existsSync(path)) {
      continue;
    }

    const bytes = readFileSync(path);
    const zip = await JSZip.loadAsync(bytes);
    const slides = Object.keys(zip.files).filter((p) => /^ppt\/slides\/[^/]+\.xml$/.test(p));
    const xml = await Promise.all(slides.map((p) => zip.file(p)!.async('string')));
    const faults = await checkLayout(bytes);
    // Share of slides that carry a chart, table, picture or drawn shapes, not only text.
    const visual = xml.filter((x) => /<p:graphicFrame|<p:pic>|prst="(ellipse|roundRect|line)"/.test(x)).length / slides.length;
    const score = Math.max(0, Math.round(100 - (faults.length / slides.length) * 50 - Math.max(0, 0.6 - visual) * 50));
    scores.push(score);
    console.log(`${id} ${String(score).padStart(3)}  ${slides.length} slides, ${faults.length} faults, ${Math.round(visual * 100)}% visual  ${prompt}`);
    for (const f of faults.slice(0, 5)) {
      console.log(`      ${f}`);
    }
  }

  if (!scores.length) {
    throw new Error(`No d01.pptx … files in ${dir}.`);
  }

  console.log(`\n${scores.length} of ${prompts.length} decks, mean score ${Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)}`);
}

void main();
