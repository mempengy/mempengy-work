/** Controls that send, pay or destroy. A list of steps does not press them: the agent asks the user, then does that one alone. */
const CONSEQUENTIAL = /\b(send|post|publish|submit|buy|pay|purchase|order|checkout|delete|remove|erase|discard|trash)\b/i;

export const isConsequential = (label: string) => CONSEQUENTIAL.test(label);
