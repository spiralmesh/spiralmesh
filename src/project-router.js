// Both formats share the same consent, worker, receipt and restart lifecycle.
import * as library from './developer-project.js';
import { LINK_REQUEST, admitLinks, linkDefinition, linkPreview, linkRequirements, linkSource, patchLinks, checkLinks } from './offline-links.js';

export { DEVELOPER_REQUESTS } from './developer-project.js';
const links=p=>p?.request===LINK_REQUEST;
export const normalizeDeveloperProject=p=>links(p)?admitLinks(p):library.normalizeDeveloperProject(p);
export const developerDefinitionDigest=p=>links(p)?linkDefinition(p):library.developerDefinitionDigest(p);
export const developerRequirements=p=>links(p)?linkRequirements(p):library.developerRequirements(p);
export const developerSource=p=>links(p)?linkSource(p):library.developerSource(p);
export const runDeveloperChecks=(candidate,p,capture)=>links(p)?checkLinks(candidate,p,capture):library.runDeveloperChecks(candidate,p,capture);
export const developerStandInPatch=p=>links(p)?patchLinks(p):library.developerStandInPatch(p);
export const developerPreviewDocument=files=>Object.keys(files).every(name=>name.endsWith('.html'))?linkPreview(files):library.developerPreviewDocument(files);

