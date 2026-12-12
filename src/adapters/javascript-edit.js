import { canonical } from '../canon.js';
import { artifact } from '../javascript-project.js';

export const editSchema={type:'object',properties:{tool:{type:'string',enum:['check_edit','decline']},
  edits:{type:'array',maxItems:16,items:{type:'object',properties:{path:{type:'string'},find:{type:'string'},replace:{type:'string'}},
    required:['path','find','replace'],additionalProperties:false}}},required:['tool','edits'],additionalProperties:false};

export function applySourceEdits(content,edits,project) {
  artifact(content,project);
  const files=JSON.parse(content);
  if (!Array.isArray(edits) || edits.length>16) throw Error('Supply up to sixteen exact replacements.');
  for (const edit of edits) {
    if (!edit || !Object.hasOwn(files,edit.path) || typeof edit.find!=='string' || !edit.find ||
        typeof edit.replace!=='string' || edit.find.length>8192 || edit.replace.length>8192) throw Error('Replacement outside approved paths or limits.');
    const source=files[edit.path], at=source.indexOf(edit.find);
    if (at<0 || source.indexOf(edit.find,at+1)!==-1) throw Error('The search text must occur exactly once in '+edit.path+'.');
    files[edit.path]=source.slice(0,at)+edit.replace+source.slice(at+edit.find.length);
  }
  const candidate=canonical(files);
  artifact(candidate,project);
  return candidate;
}

