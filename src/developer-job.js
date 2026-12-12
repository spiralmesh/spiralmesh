// Bind an imported project's scope, executable checks and delivered bytes to the same artifact.
import { canonical, digest, sha256Hex } from './canon.js';
import { BUILD_WEIGHT, normalizedSourceReview } from './adapters/local-review.js';
import { recordedReviewerSpec } from './worker-profile.js';
import {sha, matchesExecution, PROFILE as JS_PROFILE} from './javascript-project.js';
import { projectArtifact, projectCandidate, normalizeDeveloperProject, developerSource, developerRequirements, developerDefinitionDigest } from './project-router-v2.js';
import { isConnectorCard } from './connector-protocol.js';

export const DEVELOPER_PROFILE = 'static-project-repair';
export const DEVELOPER_RUNNER = 'static-project-repair.v1';

export function sourcePatch(before, after, path) {
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let first = 0;
  while (first < Math.min(oldLines.length, newLines.length) && oldLines[first] === newLines[first]) first++;
  let endOld = oldLines.length, endNew = newLines.length;
  while (endOld > first && endNew > first && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld--; endNew--;
  }
  return { path, startLine: first + 1, removed: oldLines.slice(first, endOld).join(''),
    inserted: newLines.slice(first, endNew).join('') };
}

export function projectPatch(before, after, source) {
  if (source.profile !== JS_PROFILE) return sourcePatch(before, after, source.editableFile);
  try {
    const original=JSON.parse(before), edited=JSON.parse(after);
    return {path:source.editableFile,files:source.editableFiles.filter(n=>original[n]!==edited[n]).map(n=>sourcePatch(original[n],edited[n],n))};
  } catch {return {path:source.editableFile,files:[],invalid:true};}
}

export function sourceReviewBundle(project, candidate, revision, run) {
  const source=developerSource(project);
  const files=projectArtifact(candidate.content,project);
  const patch=projectPatch(projectCandidate(project),candidate.content,source);
  const scope={kind:'javascript-project',candidateHash:candidate.hash,toVersion:candidate.version,requirementRevision:revision,
    requirementDigest:sha(canonical({request:project.request,criteria:developerRequirements(project).criteria})),
    filesDigest:sha(canonical(run.execution.fileHashes)),patchDigest:sha(canonical(patch)),executionDigest:run.evidenceDigest};
  const binding=sha(canonical(scope));
  return {files,patch,request:project.request,execution:run.execution,scope,binding};
}

export function developerRunMatches(run, job, candidate) {
  const evidence = run.execution;
  if (!evidence || run.candidateHash !== candidate.hash || evidence.candidateHash !== candidate.hash ||
      run.version !== candidate.version || run.definitionDigest !== job.checksDigest || evidence.definitionDigest !== job.checksDigest) return false;
  if (!Array.isArray(evidence.results) || evidence.results.length !== job.checks.length ||
      !job.checks.every(c => evidence.results.some(r => c.id === r.id && ['failed','passed','blocked'].includes(r.status)))) return false;
  if (evidence.status === 'blocked') return true;
  const project = job.project?.editableFile ? job.project : developerSource(job.project);
  if (project.profile === JS_PROFILE) return matchesExecution(evidence,project,candidate,job.requirementRevision);
  if (project.profile === 'project-command.v1') {
    const spec = project.acceptance;
    const isolation=evidence.permissions?.measured;
    if (!evidence.acceptance || !Array.isArray(evidence.invocation?.arguments) || canonical(evidence.acceptance)!==canonical(spec) ||
        isolation?.networkMode!=='none' || isolation?.readOnlyRoot!==true || isolation?.privileged!==false ||
        isolation?.projectMountWritable!==false || isolation?.mountCount!==1 || isolation?.noNewPrivileges!==true ||
        !isolation?.capDrop?.includes('ALL') || isolation?.user!=='65534:65534' || evidence.requirementRevision!==job.requirementRevision ||
        evidence.invocation?.executable!==spec.command[0] || evidence.invocation?.cwd!==spec.cwd ||
        canonical(evidence.invocation?.arguments)!==canonical(spec.command.slice(1)) || evidence.invocation?.shell!==false ||
        evidence.environment?.image!==spec.imageId || evidence.permissions?.network!=='none') return false;
  }
  const src = job.project?.files && job.project.editableFile ? job.project : developerSource(job.project);
  for (const [name, hash] of Object.entries(src.files)) {
    if (evidence.fileHashes?.[name] !== (name === src.editableFile ? candidate.hash : hash)) return false;
  }
  return evidence.status === 'passed' ? evidence.exitCode === 0 && evidence.results.every(r => r.status === 'passed')
    : evidence.status === 'failed' && evidence.results.some(r => r.status === 'failed');
}

export function grantTerms(grant) {
  const {status,...terms}=grant;
  return terms;
}

// A native attempt that left the files it was given unchanged, so its capture is no draft: a verified no-change, or a
// native completion whose capture holds exactly the approved files, named by its own marker (src/jobs.js
// receiveFilesystemInterruption). The native capture rule of verifyReceipt binds both records to that capture.
export function unchangedNative(attempt, events) {
  if (attempt?.state !== 'executed' || attempt.nativeInterruption?.complete !== true) return false;
  return attempt.nativeInterruption.kind === 'no_change' || (attempt.nativeInterruption.kind === 'completed' &&
    events.some(e => e.type === 'candidate.identical_approved' && e.data?.attemptId === attempt.id));
}

// A builder attempt, not native, whose reply held exactly the approved files, named by its own marker (src/jobs.js
// #returnedApproved): it authored nothing.
export function unchangedBuilder(attempt, events) {
  return attempt?.state === 'executed' && !attempt.nativeInterruption && !attempt.nativeEvidence &&
    events.some(e => e.type === 'candidate.identical_approved' && e.data?.attemptId === attempt.id);
}

// The newest event that saved the job's draft. A save by an attempt that left the approved files unchanged is no draft:
// the capture of a native attempt that unchangedNative names, and a checkpoint of a builder whose reply held exactly the
// approved files once the draft from before that builder is back (src/jobs.js #returnedApproved), that is, unless the
// draft still names that builder. A file saved through the project connector is a draft save too, with the same exclusion
// for a connector step that finished with the approved files (DESIGN-CONNECTOR-001-r2 3.6, draft records item 1).
export function draftEvent(events, attempts, draft) {
  const attempt=e=>(attempts ?? []).find(a=>a.id===e.data?.attemptId);
  return events.findLast(e=>['terminal.checkpoint','local.checkpoint','terminal.files_captured','restart.saved_snapshot_held','connector.file_saved'].includes(e.type) &&
    !(e.type==='terminal.files_captured' && unchangedNative(attempt(e),events)) &&
    !(['terminal.checkpoint','local.checkpoint','connector.file_saved'].includes(e.type) && e.data?.attemptId!==draft?.attemptId && unchangedBuilder(attempt(e),events)));
}

// The events that save a draft a later worker may continue from (verifyProjectScope's continuation check).
const DRAFT_SAVES = Object.freeze(['terminal.checkpoint','local.checkpoint','terminal.files_captured','connector.file_saved']);

export async function projectContextValid(job) {
  try {
    const created=job.events.findLast(e=>['job.created','job.draft_revised','job.requirement_revised'].includes(e.type));
    const facts=developerRequirements(job.project);
    const last=job.candidates.at(-1);
    const event=job.events.findLast(e=>['candidate.added','candidate.rechecked'].includes(e.type));
    const run=job.checkRuns.at(-1);
    if (!created || canonical(created.data.project)!==canonical(developerSource(job.project)) ||
        created.data.requirementRevision!==job.requirementRevision ||
        job.goal!==facts.goal || canonical(job.criteria)!==canonical(facts.criteria) || canonical(job.checks)!==canonical(facts.checks) ||
        created.data.checksDigest!==job.checksDigest || await developerDefinitionDigest(job.project)!==job.checksDigest ||
        created.data.baselineEvidenceDigest!==await digest(job.baselineRun)) return false;
    if (job.progress) {
      const p=job.progress;
      // A save by an attempt that left the files unchanged is no draft (the same rule as verifyProjectScope below).
      const saved=draftEvent(job.events,job.attempts,p);
      if (p.path!==developerSource(job.project).editableFile || saved?.data?.attemptId!==p.attemptId ||
          saved.data.hash!==p.hash || await sha256Hex(p.content)!==p.hash ||
          p.requirementRevision!==saved.data.requirementRevision) return false;
    }
    if (!last) return !event && !run;
    if ((last.provenance || event?.data.provenance) && (!last.provenance || !event?.data.provenance ||
        canonical(last.provenance)!==canonical(event.data.provenance) || last.derivedFrom!==event.data.derivedFrom)) return false;
    return event && run && last.hash===event.data.hash && await sha256Hex(last.content)===last.hash &&
      run.status===event.data.checkRun && run.evidenceDigest===event.data.evidenceDigest &&
      await digest(run.execution)===event.data.evidenceDigest &&
      (run.status==='blocked' || canonical(run.results)===canonical(run.execution.results));
  } catch {
    return false;
  }
}

export async function verifyProjectScope(receipt, created) {
  const j = receipt.job;
  try {
    const project = normalizeDeveloperProject({files:j.projectFiles,request:j.goal});
    const src = developerSource(project);
    const requirements = developerRequirements(project);
    if (canonical(src) !== canonical(j.project) || canonical(created.data.project) !== canonical(src) ||
        j.checksDigest !== created.data.checksDigest || j.checksDigest !== await developerDefinitionDigest(project) ||
        canonical(j.criteria) !== canonical(requirements.criteria) || j.goal !== requirements.goal ||
        canonical(j.checks) !== canonical(requirements.checks)) return false;
    const baseline = receipt.baselineRun;
    const baseCode = projectCandidate(project);
    const baseHash = await sha256Hex(baseCode);
    if (!baseline || baseline.candidateHash !== baseHash || created.data.baselineEvidenceDigest !== await digest(baseline) ||
        baseline.definitionDigest !== j.checksDigest || (baseline.status !== 'failed' && !(created.type === 'job.requirement_revised' && baseline.status === 'passed')) ||
        !developerRunMatches({execution:baseline, definitionDigest:j.checksDigest,candidateHash:baseHash,version:0},j,{version:0,hash:baseHash,content:baseCode})) return false;
    // A save by an attempt that left the files unchanged is no draft; the marker rules bind that save (src/jobs.js).
    const savedDraft=receipt.unfinishedDraft, savedEvent=draftEvent(receipt.events,receipt.attempts,savedDraft);
    if (savedDraft || savedEvent) {
      if (savedEvent?.type === 'restart.saved_snapshot_held' &&
          (!savedDraft || await digest(projectArtifact(savedDraft.content,project))!==savedEvent.data.treeDigest ||
           !receipt.events.some(e=>e.type==='restart.reconciled' && e.seq>savedEvent.seq && e.data.attemptId===savedDraft.attemptId))) return false;
      if (!savedDraft || !savedEvent || savedEvent.data.hash!==savedDraft.hash || savedDraft.attemptId!==savedEvent.data.attemptId ||
          savedDraft.requirementRevision!==savedEvent.data.requirementRevision || savedDraft.path!==src.editableFile ||
          await sha256Hex(savedDraft.content)!==savedDraft.hash) return false;
    }
    for (let i = 0; i < receipt.candidates.length; i++) {
      const candidate = receipt.candidates[i];
      const before = i ? receipt.candidates[i-1].content : baseCode;
      if (candidate.provenance && candidate.derivedFrom===null &&
          await digest(projectArtifact(candidate.content,project))!==candidate.provenance.originalTreeDigest) return false;
      if (canonical(candidate.patch) !== canonical(projectPatch(before,candidate.content,src))) return false;
    }
    if (src.profile===JS_PROFILE) {
      for (const r of receipt.reviews) {
        const attempt=receipt.attempts.find(a=>a.id===r.attemptId);
        const candidate=receipt.candidates.find(c=>c.version===r.version);
        const reviewed=attempt?.packet?.reviewBundle;
        const run=receipt.checkRuns.find(x=>x.version===r.version && x.evidenceDigest===r.scope?.executionDigest);
        if (!candidate || !reviewed || !run || !attempt.packet.project) return false;
        const bundle=sourceReviewBundle(attempt.packet.project,candidate,attempt.packet.requirementRevision,run);
        const replyText=attempt.output?.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g,'');
        const reply=JSON.parse(replyText);
        if (reply.ack!==attempt.packetHash.slice(0,16) || reply.reviewBinding!==bundle.binding || reply.verdict!==r.statedVerdict ||
            (reply.findings??[]).length!==r.findingIds.length || (reply.verdict==='pass' && !(reply.findings??[]).some(f=>f.severity!=='minor')?'pass':'fail')!==r.verdict) return false;
        const conn=receipt.connections.find(c=>c.id===attempt.connectionId);
        if (conn?.kind==='ollama') {
          const [g,...others]=attempt.sourceGenerations??[];
          const spec=recordedReviewerSpec(conn.model);
          if (!spec || !g || others.length || g.intent.reviewBinding!==bundle.binding || g.intent.weightDigest!==spec.weight ||
              attempt.modelWeightDigest!==spec.weight || conn.weightDigest!==spec.weight || attempt.modelDigest!==spec.digest ||
              g.observation?.model!==spec.model || !g.observation.complete || g.observation.stop==='length' ||
              typeof g.observation.rawReview!=='string' || sha(g.observation.rawReview)!==g.observation.contentDigest) return false;
          const raw=JSON.parse(g.observation.rawReview);
          const normalized=g.intent.reviewFormat===undefined?raw:normalizedSourceReview(raw,attempt.packet,g.intent.reviewFormat);
          if (!normalized || raw.reviewBinding!==bundle.binding || normalized.verdict!==reply.verdict || canonical(normalized.findings)!==canonical(reply.findings)) return false;
        }
        if (canonical(reviewed)!==canonical(bundle) || canonical(r.scope)!==canonical({...bundle.scope,binding:bundle.binding}) ||
            r.scope.binding!==attempt.reviewBinding) return false;
      }
    }
    if (j.requirementRevision !== created.data.requirementRevision) return false;
    const initial = receipt.events.findLast(e => ['job.created','job.draft_revised'].includes(e.type));
    const revisions = [initial, ...receipt.events.filter(e => e.type === 'job.requirement_revised')];
    const history = [...(receipt.requirementHistory ?? []), {goal:j.goal,requirementRevision:j.requirementRevision,
      checksDigest:j.checksDigest,baselineRun:baseline}];
    if (history.length !== revisions.length) return false;
    for (const [i,scope] of history.entries()) {
      const event = revisions[i];
      const owned = normalizeDeveloperProject({files:j.projectFiles,request:scope.goal});
      if (!event || canonical(event.data.project) !== canonical(developerSource(owned)) ||
          event.data.goalDigest !== await digest(scope.goal) || event.data.checksDigest !== scope.checksDigest ||
          scope.checksDigest !== await developerDefinitionDigest(owned) ||
          event.data.requirementRevision !== scope.requirementRevision ||
          event.data.baselineEvidenceDigest !== await digest(scope.baselineRun)) return false;
      if (i > 0) {
        const decision = receipt.decisions.find(d => d.id === event.data.decisionId);
        const grantEvent = receipt.events[event.seq];
        const grant = receipt.grants.find(g => g.id === grantEvent?.data?.grantId);
        const recheckEvent = receipt.events[event.seq + 1];
        const rebound=decision?.kind==='recovery_requirement' && decision.candidateHash===null;
        const recoveryRecorded=rebound ? recheckEvent?.type==='recovery.requirement_bound' &&
          recheckEvent.data.attemptId===decision.recovery?.attemptId && recheckEvent.data.requirementRevision===scope.requirementRevision :
          recheckEvent?.type==='candidate.rechecked' && recheckEvent.data.hash===decision?.candidateHash;
        if (!recoveryRecorded || scope.requirementRevision !== history[i-1].requirementRevision + 1 ||
            decision?.choice !== 'change_requirement' || decision.decidedBy !== event.data.by ||
            decision.requirementCard?.digest !== event.data.cardDigest || grantEvent?.type !== 'consent.given' ||
            grant?.cardDigest !== event.data.cardDigest || grant.by !== event.data.by ||
            canonical(grant.lines) !== canonical(decision.requirementCard.lines)) return false;
      }
    }
    const grants=receipt.events.filter(e=>e.type==='consent.given');
    if (grants.length!==receipt.grants.length) return false;
    for (const [i,g] of receipt.grants.entries()) {
      if (grants[i].data.grantId!==g.id || grants[i].data.termsDigest!==await digest(grantTerms(g))) return false;
    }
    const issued=new Set(receipt.events.filter(e=>['attempt.queued','attempt.sent'].includes(e.type) && e.data.packetHash).map(e=>e.data.attemptId));
    if (issued.size!==receipt.attempts.length || receipt.attempts.some(a=>!issued.delete(a.id))) return false;
    for (const a of receipt.attempts) {
      const intent = receipt.events.find(e => ['attempt.queued','attempt.sent'].includes(e.type) && e.data.attemptId === a.id && e.data.packetHash);
      const scope = history[revisions.findLastIndex(e => e.seq < intent?.seq)];
      const steps=receipt.events.filter(e=>e.type==='local.step_recorded' && e.data.attemptId===a.id).map(e=>e.data.step);
      if (canonical(steps)!==canonical(a.localSteps ?? []) ||
          (a.localTrace && (canonical(a.localTrace.steps)!==canonical(steps) || a.localTrace.calls!==(a.localCallCount ?? 1)))) return false;
      const generationIntent=receipt.events.filter(e=>e.type==='local.generation_intent' && e.data.attemptId===a.id);
      const observed=receipt.events.filter(e=>e.type==='local.generation_observed' && e.data.attemptId===a.id);
      const generations=a.sourceGenerations??[];
      if (generations.length!==generationIntent.length || generations.length>(a.localCallCount??1) ||
          generations.filter(g=>g.observation).length!==observed.length || generations.some((g,i)=>
            g.intent.number!==i+1 || canonical(g.intent)!==canonical(generationIntent[i].data.intent) ||
            g.observation && (g.observation.number!==i+1 || canonical(g.observation)!==canonical(observed[i]?.data.observation)))) return false;
      if (src.profile===JS_PROFILE && a.sourceGenerations?.length && a.action!=='review' && a.modelWeightDigest!==BUILD_WEIGHT) return false;
      const recoveredEvents=receipt.events.filter(e=>e.type==='local.recovered_baseline_checked' && e.data.attemptId===a.id);
      const recovered=a.recoveredBaselineCheck;
      if (recovered || recoveredEvents.length) {
        const event=recoveredEvents[0];
        const draft=a.packet.continuation?.unfinishedDraft;
        const capture=receipt.events.find(e=>e.type==='terminal.files_captured' && e.data.attemptId===draft?.attemptId);
        if (!scope || !recovered || !draft || recoveredEvents.length!==1 || src.profile!==JS_PROFILE ||
            !capture || capture.data.status!=='captured' || capture.data.treeDigest!==a.privateBaselineDigest ||
            capture.data.hash!==draft.hash || capture.seq>=intent.seq || intent.seq>=event.seq ||
            (generationIntent.length && event.seq>=generationIntent[0].seq) ||
            event.data.hash!==draft.hash || event.data.requirementRevision!==scope.requirementRevision ||
            event.data.evidenceDigest!==await digest(recovered) ||
            !developerRunMatches({execution:recovered,candidateHash:draft.hash,version:0,definitionDigest:scope.checksDigest},
              {...j,project:a.packet.source,checksDigest:scope.checksDigest,requirementRevision:scope.requirementRevision},
              {hash:draft.hash,version:0,content:draft.content})) return false;
      }
      const localResults=a.localChecks ?? [];
      if (a.packet.source.profile===JS_PROFILE && (a.localCandidates?.length??0)!==localResults.length) return false;
      const rejections=receipt.events.filter(e=>e.type==='local.edit_rejected' && e.data.attemptId===a.id);
      if (rejections.length!==(a.rejectedEdits?.length??0) || rejections.some((e,i)=>e.data.digest!==sha(canonical(a.rejectedEdits[i])))) return false;
      const checkEvents=receipt.events.filter(e=>e.type==='local.check_ran' && e.data.attemptId===a.id);
      if (localResults.length!==checkEvents.length || localResults.length>2) return false;
      for (const [k,execution] of localResults.entries()) {
        const event=checkEvents[k];
        if (!scope || event.data.evidenceDigest!==await digest(execution) ||
            event.data.requirementRevision!==scope.requirementRevision || event.data.hash!==execution.candidateHash ||
            !developerRunMatches({execution,candidateHash:execution.candidateHash,version:0,definitionDigest:scope.checksDigest},
              {...j,project:a.packet.source,checksDigest:scope.checksDigest,requirementRevision:scope.requirementRevision},
              {hash:execution.candidateHash,version:0,content:a.localCandidates?.[k]})) return false;
      }
      if (a.packet.continuation?.unfinishedDraft) {
        const p=a.packet.continuation.unfinishedDraft;
        const saved=receipt.events.findLast(e=>DRAFT_SAVES.includes(e.type) && e.seq<intent?.seq && e.data.attemptId===p.attemptId);
        // On a connector card the attempt that hands over may differ from the draft's writer (a later step saved nothing): the
        // writer's last save before this attempt must be the draft, and no other attempt saved a draft between that save and
        // this attempt (DESIGN-CONNECTOR-001-r2 3.6, draft records item 3). Every other card keeps the beta.9 equality.
        const linked=isConnectorCard(receipt.recoveryTrial)
          ? Boolean(saved) && !receipt.events.some(e=>DRAFT_SAVES.includes(e.type) && e.seq>saved.seq && e.seq<intent?.seq && e.data.attemptId!==p.attemptId)
          : a.packet.continuation.priorAttemptId===p.attemptId;
        if (saved?.data.hash!==p.hash || saved.data.requirementRevision!==p.requirementRevision ||
            await sha256Hex(p.content)!==p.hash || p.path!==src.editableFile || !linked) return false;
      }
      if (!intent || !scope || intent.data.packetHash !== a.packetHash || await digest(a.packet) !== a.packetHash ||
          canonical(a.packet.project) !== canonical({...project,request:scope.goal}) || a.packet.requirementRevision !== scope.requirementRevision ||
          a.packet.baseline?.definitionDigest !== scope.checksDigest) return false;
    }
    return true;
  } catch { return false; }
}
