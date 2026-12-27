import { z } from 'zod';

/** The arguments more than one artifact tool takes. */

export const authorArg = z
  .string()
  .optional()
  .describe(
    'Who the artifact is by, when that is not you: "user" if the content is the user\'s own (they wrote or dictated it and you are only putting it in place), or the name of the agent whose work it is. Leave out when you wrote it.'
  );

export const replaceArg = z.boolean().optional().describe('Only when the user asked to start over: replace the artifact that already has this title.');
/** Titles are shown as written, so a tag or an escape in one would be read as such. */
export const titleArg = (what: string) => z.string().describe(`${what}. Plain text: write characters such as "&" as they are, with no HTML tags or escapes.`);

export const baseVersionArg = z
  .number()
  .int()
  .optional()
  .describe('The version you read (artifact_read shows it). Pass it whenever you replace the whole text, so changes made since are kept or reported.');

export const idArg = z.number().optional().describe('Artifact id from artifact_list. Required when the chat has more than one artifact.');
