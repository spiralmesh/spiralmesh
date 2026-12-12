// The attended profile authorizes one catalog draft with fixed routes and a fixed job envelope.
// A fresh store is reserved by the CLI. Reads, stop, and the normal receipt remain available.
export const witnessCaps = Object.freeze({maxCalls:4, maxMinutes:5, maxRepairRounds:1, maxCostUsd:0.10});
export const witnessModels = Object.freeze({builder:'claude-sonnet-5-5',checker:'claude-haiku-5-5'});

export async function prepareCatalogWitness(engine, sid, key) {
  if (Object.keys(engine.state.jobs).length || engine.listConnections().length) {
    throw Error('The attended run requires a fresh, dedicated store.');
  }
  const ids = {};
  for (const [role, model] of Object.entries(witnessModels)) {
    const connection = await engine.addConnection(sid,{
      kind:'anthropic', baseUrl:'https://api.anthropic.com', key, model, label:model,
      maxOutputTokens:1024, timeoutMs:30_000, capabilities:['build','review'],
    });
    if (connection.costBound !== 'trusted') throw Error('A pinned provider route has no trusted price.');
    ids[role] = connection.id;
  }
  return ids;
}

export function witnessAllows(route, body) {
  if (route === '/api/verify' || route === '/api/stop-all' || route === '/api/jobs') return true;
  const action = /^\/api\/jobs\/[\w-]+\/(revise-draft|consent|stop|decide)$/.exec(route)?.[1];
  return Boolean(action) && (action !== 'decide' || ['keep_unresolved','stop','cancel'].includes(body?.choice));
}

export function witnessJob(body, roles) {
  const allowed = ['projectId','catalog','builder','checker','backups','carryForward','saveLessons','autoContinue','caps','expectedRevision'];
  if (!body || !body.catalog || Object.keys(body).some(k => !allowed.includes(k)) ||
      !body.caps || Object.keys(body.caps).some(k => !Object.hasOwn(witnessCaps,k)) ||
      (body.backups !== undefined && !Array.isArray(body.backups)) ||
      (body.carryForward !== undefined && !Array.isArray(body.carryForward)) ||
      body.projectId !== 'club-catalog' || body.builder !== roles.builder || body.checker !== roles.checker ||
      body.backups?.length || body.carryForward?.length || body.saveLessons || body.autoContinue ||
      !Object.entries(witnessCaps).every(([k,v]) => body.caps?.[k] === v)) {
    throw Error('Use the two named workers, no backups or notes, and the approved catalog limits.');
  }
  return {projectId:'club-catalog', catalog:body.catalog, ...roles, caps:{...witnessCaps}, autoContinue:false,
    ...(Object.hasOwn(body,'expectedRevision') ? {expectedRevision:body.expectedRevision} : {})};
}
