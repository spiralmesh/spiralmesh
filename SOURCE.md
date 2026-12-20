# Compare the source and the Windows download

Check the outer archive first. The Windows ZIP has SHA-256 `42b5a82677362ebe07d01498c1dcbff784d01991897ba2345cd8716668f99e74` and contains 140 files under one top-level folder. Run `.\spiralmesh.cmd verify` from a clean extraction. An intact copy reports 139 matching files.

For each line of the ZIP's `SHA256SUMS`, compare the SHA-256 at the same relative path in a clean checkout of `beta1.2-rc.2`, skipping `runtime/win-x64/node.exe`. All 138 remaining entries should match byte for byte. The Windows binary is Node.js 26.14.0 with SHA-256 `14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623`. Its license is included.

The checkout adds GitHub presentation, contribution templates, release documentation and this comparison guide. The hosted Connector is a separate service and is excluded. A matching hash checks content. It does not establish the author's identity.
