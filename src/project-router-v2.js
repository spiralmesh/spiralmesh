// Keep the original router byte-for-byte available to offline-link receipts that hash it.
import * as original from './project-router.js';
import { LINK_REQUEST } from './offline-links.js';
import * as js from './javascript-project.js';
import * as command from './project-command.js';

export { DEVELOPER_REQUESTS } from './project-router.js';
export const JS_PROFILE = js.PROFILE;
const commandModule = p => js.isJavaScriptProject(p) ? js : command;
const projectHasCommand = p => p?.files && Object.hasOwn(p.files, command.MANIFEST);

export const normalizeDeveloperProject = p => projectHasCommand(p) ? commandModule(p).admit(p) : original.normalizeDeveloperProject(p);
export const developerDefinitionDigest = p => projectHasCommand(p) ? commandModule(p).definition(p) : original.developerDefinitionDigest(p);
export const developerRequirements = p => projectHasCommand(p) ? commandModule(p).requirements(p) : original.developerRequirements(p);
export const developerSource = p => projectHasCommand(p) ? commandModule(p).source(p) : original.developerSource(p);
export const runDeveloperChecks = (content, p, capture, context) => projectHasCommand(p) ? commandModule(p).run(content, p, capture, context) : original.runDeveloperChecks(content, p, capture);
export const developerStandInPatch = p => projectHasCommand(p) ? projectCandidate(p) : original.developerStandInPatch(p);
export const developerPreviewDocument = files => projectHasCommand({files}) ? commandModule({files}).preview(files) : original.developerPreviewDocument(files);
export const projectAcceptance = p => projectHasCommand(p) ? commandModule(p).acceptance(p) : null;
export const projectCandidate = (p, files=p.files) => js.isJavaScriptProject(p) ? js.candidate(p,files) : files[developerSource(p).editableFile];
export const projectArtifact = (content,p) => js.isJavaScriptProject(p) ? js.artifact(content,p) : {...p.files,[developerSource(p).editableFile]:content};
export const projectRequests = p => projectHasCommand(p) ? commandModule(p).requests(p) : p?.request === LINK_REQUEST ? [LINK_REQUEST] : [...original.DEVELOPER_REQUESTS];
