# Included Node.js runtimes

The application ships Node.js 26.14.0 for Windows x64 and for glibc-based Linux x64; this beta supports Windows only. It needs no npm install, Python or internet access for ordinary use or independent verification. A local Chromium browser is optional for the automated browser walkthrough. Other architectures can use their own compatible Node runtime and `node verify.mjs`. The Node license and bundled third-party notices are included for each runtime: [Windows x64](NODE-LICENSE.txt) and [Linux x64](linux-x64/NODE-LICENSE.txt).

| File | Provenance | SHA-256 |
| --- | --- | --- |
| `win-x64/node.exe` | Official Node.js 26.14.0 Windows x64 binary from `node-v26.14.0-win-x64.zip` on nodejs.org. The ZIP matched the SHA-256 listed in the release's signed `SHASUMS256.txt`. | `14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623` |
| `linux-x64/node` | Official Node.js 26.14.0 Linux x64 binary (`bin/node`) from `node-v26.14.0-linux-x64.tar.xz` on nodejs.org. The archive matched the SHA-256 listed in the release's signed `SHASUMS256.txt`. | `60d8c15fd5297c82b93afb606a1031a05abff9d2b7d00dc7db1a280198a774bb` |
