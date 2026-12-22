const kTokens = (tokens: number) => `${Math.round(tokens / 1000)}k`;

/** What has been used: 5137k reads badly, so from a million up it says 5.1M. */
export const formatUsedTokens = (tokens: number) => (tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : kTokens(tokens));

/** An amount the user chose or is offered, with no decimal it does not need: 5M, 1.5M, 400k. */
export const formatBudget = (tokens: number) => (tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(1)}M` : kTokens(tokens));
