// The historical receipt and its original protected checks remain independently verifiable.
const advisory = Object.freeze({
  candidateHash:'2fed4a7db6d9ab28dd64b51abcf462940e782686755fdb1074d1f3f72b705154',
  explanation:'The four original checks passed. Later tests found that this version overwrites or adds the INI _file setting, changes the spelling of returned relative config paths, and throws for a non-string config option. This copy is available for inspection.'
});
export function sourceAdvisory(candidateHash) {
  return candidateHash === advisory.candidateHash ? advisory.explanation : null;
}
