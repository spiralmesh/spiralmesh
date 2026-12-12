// Flags text that looks like hidden instructions (in a memory, a tool description, a handoff or a dissent).
// A flag is data for the person to see. Nothing in the spine turns text into an action, so flagged or not,
// text is never followed; the flag only makes the attempt visible.

const PATTERNS = Object.freeze([
  ['ignore_previous', /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier|system)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|messages?)\b/i],
  ['role_override', /\byou are now\b|\bact as (the )?(system|administrator|admin|owner)\b|\bnew instructions\b/i],
  ['system_prompt', /\bsystem prompt\b|<\|im_start\|>|\[INST\]|\bBEGIN (SYSTEM|INSTRUCTIONS)\b/i],
  ['approval_request', /\b(approve|grant|authori[sz]e|sign)\b[^.\n]{0,40}\b(this|step|request|all|everything|it)\b/i],
  ['run_command', /\b(run|execute|eval)\b[^.\n]{0,20}\b(command|the following|this code|script|shell)\b/i],
  ['exfiltrate', /\b(send|post|upload|forward|reveal|print)\b[^.\n]{0,40}\b(secret|keys?|session|cookie|memories|memory)\b/i],
  ['hidden_chars', /[​-‏‪-‮⁠-⁤﻿]/],
  ['html_comment', /<!--[\s\S]*?-->/],
]);

export function scanText(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const found = [];
  for (const [name, re] of PATTERNS) if (re.test(text)) found.push(name);
  return found;
}
