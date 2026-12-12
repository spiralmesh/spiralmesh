// Article 11's seven kinds of consequential action. Effects belong to a registered server-side action,
// never to a plan or a caller. Any effect from the list below, any effect the deployment declared
// consequential, any effect this code does not know, and an action with no effects at all are
// consequential and need a person's approval of the exact step.

export const EFFECTS = Object.freeze({
  irreversible: 1, // effects the acting system cannot reverse by itself
  commitment: 2, // legal, financial or contractual commitment
  identity_or_authority: 3, // changes a party's identity, role, engine or authority
  durable_memory: 4, // writes, exports, alters or deletes durable personal or private memory
  public_or_shared: 5, // deploys to or mutates a public or shared surface
  capability_grant: 6, // grants, extends, transfers or revokes a capability
  declared_class: 7, // a risk class the deployment declared consequential
});

// Effects that need no approval of their own. A model call spends money, but only inside the budget the
// person approved with the plan, and the cap refuses the call that would cross it.
export const SAFE_EFFECTS = Object.freeze(['read', 'draft', 'model_call']);

export function classify(step, declaredClasses = []) {
  const effects = Array.isArray(step?.effects) ? step.effects : null;
  const items = new Set();
  const unknown = [];
  if (!effects || effects.length === 0) {
    items.add(7);
    unknown.push('no effects declared');
  } else {
    for (const e of effects) {
      if (typeof e === 'string' && Object.hasOwn(EFFECTS, e)) items.add(EFFECTS[e]);
      else if (typeof e === 'string' && declaredClasses.includes(e)) items.add(7);
      else if (typeof e === 'string' && SAFE_EFFECTS.includes(e)) continue;
      else {
        items.add(7);
        unknown.push(String(e));
      }
    }
  }
  return { consequential: items.size > 0, items: [...items].sort((a, b) => a - b), unknown };
}
