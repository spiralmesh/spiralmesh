// The ChatGPT plan route (Sign in with ChatGPT and a managed Codex launch) was removed from the package: SPIRALMESH signs
// no one in to ChatGPT and starts no Codex session. These two names identify that route's first AI on the cards and
// receipts of earlier releases. The receipt verifier (src/jobs.js) reads them, and so does the refusal of such a card's
// Start (src/server.js, CODEX_ROUTE_REMOVED).
export const nativePlanModel = 'gpt-5.6-sol';
export const nativePlanProvider = 'openai_chatgpt_plan';
