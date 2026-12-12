// A separate local owner action, run after the source job has completed with an
// independent review. Read the existing state directly; no providers are started.
import {parseArgs} from 'node:util';
import path from 'node:path';
import {FileStore} from '../src/store.js';
import {verifyReceipt} from '../src/jobs.js';
import {projectArtifact,JS_PROFILE} from '../src/project-router-v2.js';
import {AttemptFiles,treeDigest} from '../src/attempt-files.js';
import {sourceAdvisory} from '../src/source-advisory.js';

const {values} = parseArgs({options:{store:{type:'string'},job:{type:'string'},owner:{type:'string'},
  receipt:{type:'string'},apply:{type:'boolean'},help:{type:'boolean'}}});
const usage = 'node bin/apply-reviewed.mjs --store <local job store> --job <job ID> --owner <project folder> --receipt <reviewed receipt payloadDigest> --apply';
if (values.help) console.log(usage);
else {
  try {
    if (!values.store || !values.owner || !values.job || !/^[a-f0-9]{64}$/.test(values.receipt??'') || !values.apply) throw Error(usage);
    const root = path.resolve(values.store);
    const state = await new FileStore(root).load();
    const job = state?.jobs?.[values.job];
    const r = job?.frozenReceipt, accepted = r?.acceptance;
    if (!job || job.status !== 'complete' || job.id !== values.job || r?.job?.id !== job.id ||
        r.job.project?.profile !== JS_PROFILE || r.payloadDigest !== values.receipt || r.job.goal !== job.goal ||
        r.job.requirementRevision !== job.requirementRevision || r.anchor?.head !== job.events.at(-1)?.hash ||
        r.anchor?.count !== job.events.length || !accepted || accepted.exception || r.trust.simulated ||
        !(await verifyReceipt(r)).ok) throw Error('A current accepted JavaScript receipt with a matching owner-selected digest is required.');
    const review = r.reviews.find(v=>v.id===accepted.reviewId);
    const candidate = r.candidates.at(-1), check = r.checkRuns.find(v=>v.id===accepted.checkRunId);
    const hold = sourceAdvisory(candidate?.hash);
    if (hold) throw Error('Applying this reviewed output is on hold. '+hold);
    if (!candidate || review?.countsAsIndependent !== true || review.verdict !== 'pass' ||
        check?.status !== 'passed' || check.candidateHash !== candidate.hash ||
        accepted.candidateHash !== candidate.hash || !review.scope) throw Error('The final candidate needs passing checks and independent review.');
    const project = {files:r.job.projectFiles, request:r.job.goal};
    const finalFiles = projectArtifact(candidate.content,project);
    const result = new AttemptFiles(root).applyReviewed({ownerDir:values.owner, baselineFiles:project.files,
      finalFiles, writablePaths:r.job.project.editableFiles, reviewedTreeDigest:treeDigest(finalFiles)});
    console.log(JSON.stringify(result,null,2));
    if (result.status !== 'applied') process.exitCode = 2;
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
