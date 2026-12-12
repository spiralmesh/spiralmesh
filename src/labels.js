// Article 7: every consequential statement is labeled FACT, INFERRED, SPECULATIVE or UNKNOWN, and each
// label carries its source. A handoff claim without an exact label or without a source is refused.
import { refuse } from './refusal.js';

export const LABELS = Object.freeze(['FACT', 'INFERRED', 'SPECULATIVE', 'UNKNOWN']);

export function checkClaims(claims) {
  if (!Array.isArray(claims)) refuse('BAD_HANDOFF', 'claims must be a list');
  if (claims.length > 100) refuse('BAD_HANDOFF', 'too many claims');
  claims.forEach((c, i) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) refuse('BAD_HANDOFF', `claim ${i} is not an object`);
    if (typeof c.text !== 'string' || c.text.trim() === '' || c.text.length > 4000) refuse('BAD_HANDOFF', `claim ${i} text`);
    if (typeof c.label !== 'string' || !LABELS.includes(c.label)) refuse('UNLABELED_CLAIM', `claim ${i}`);
    if (typeof c.source !== 'string' || c.source.trim() === '' || c.source.length > 1000) refuse('CLAIM_WITHOUT_SOURCE', `claim ${i}`);
  });
}
