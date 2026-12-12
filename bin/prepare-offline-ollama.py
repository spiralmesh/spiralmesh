"""Prepare one CPU-only local Ollama container from already-downloaded, pinned software and weights.
Usage: python bin/prepare-offline-ollama.py --archive <official v0.40.10 linux-amd64 tar.zst> --models <Ollama models directory>
Prints the container ID. Stop it with docker stop <ID>. No image pulls or model downloads.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = "1e8ad2d2a394efdd235bee74deec237badd95142ffba77588140ab2a9ecec227"
BASE = "sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b"
MANIFEST = "8f217f769f15046c3f583b0c6a287e956e99de866fd74d47245e19147b5dcd7f"
RELATIVE = "manifests/registry.ollama.ai/library/article11/3.0"
DOCKER = ["docker", "--host", "npipe:////./pipe/docker_engine" if os.name == "nt" else "unix:///var/run/docker.sock"]

def hash_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def docker(*args):
    return subprocess.check_output([*DOCKER, *args], text=True, encoding="utf-8").strip()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--models", type=Path, required=True)
    options = parser.parse_args()
    if hash_file(options.archive) != ARCHIVE or docker("image","inspect","ubuntu:24.04","--format","{{.Id}}") != BASE:
        raise ValueError("Use the exact v0.40.10 official Linux archive and documented cached Ubuntu image.")
    if docker("image","inspect","node:25.2.1-bookworm-slim","--format","{{.Id}}") != "sha256:9b0d2dd3a55e1d10c1b17f0d1e8835b04965c7251ad65de0df67252d4a6f0159":
        raise ValueError("Use the project's pinned local Node image.")
    local_manifest = options.models.resolve()/RELATIVE
    if hash_file(local_manifest) != MANIFEST:
        raise ValueError("Installed article11:3.0 differs from this qualification.")
    with tempfile.TemporaryDirectory(prefix="spiralmesh-ollama-") as temp:
        context = Path(temp)
        node = ROOT/"runtime"/("win-x64/node.exe" if os.name == "nt" else "linux-x64/node")
        copy = "const z=require('node:zlib');const fs=require('node:fs');const {pipeline}=require('node:stream/promises');pipeline(fs.createReadStream(process.argv[1]),z.createZstdDecompress(),process.stdout).catch(()=>process.exitCode=1)"
        pipe = subprocess.Popen([str(node),"-e",copy,str(options.archive)],stdout=subprocess.PIPE)
        try:
            with tarfile.open(fileobj=pipe.stdout,mode="r|") as archive, tarfile.open(context/"cpu.tar","w") as small:
                for item in archive:
                    parts = Path(item.name).parts
                    if item.name == "bin/ollama" or (len(parts)==3 and parts[:2] == ("lib","ollama") and not item.isdir()):
                        small.addfile(item,archive.extractfile(item) if item.isfile() else None)
        finally:
            pipe.stdout.close()
            if pipe.wait() != 0:
                raise ValueError("Unable to extract verified runtime")
        shutil.copyfile(ROOT/"runtime/linux-x64/node",context/"node")
        shutil.copyfile(ROOT/"bin/ollama-contained-http.mjs",context/"http.mjs")
        (context/"Dockerfile").write_text("FROM node:25.2.1-bookworm-slim AS support\nFROM ubuntu:24.04\nCOPY --from=support /usr/lib/x86_64-linux-gnu/libatomic.so.1.2.0 /usr/lib/x86_64-linux-gnu/libatomic.so.1\nADD cpu.tar /opt/sm-ollama/\nCOPY --chmod=0555 node /opt/node\nCOPY http.mjs /opt/http.mjs\nLABEL spiralmesh.runtime=ollama-0.40.10-offline-v1\nENTRYPOINT [\"/opt/sm-ollama/bin/ollama\",\"serve\"]\n",encoding="utf-8")
        subprocess.run([*DOCKER,"build","--network=none","--pull=false","--quiet","--iidfile",str(context/"image"),str(context)],check=True,stdout=subprocess.DEVNULL)
        image=(context/"image").read_text().strip()
    # Only the specific model revision and its content blobs enter the container. No user account or workspace is mounted.
    m = json.loads(local_manifest.read_bytes())
    mounts = [(local_manifest,RELATIVE)]
    for layer in [m["config"],*m["layers"]]:
        alg, hexdigest = layer["digest"].split(":")
        if alg != "sha256" or len(hexdigest)!=64 or set(hexdigest)-set("0123456789abcdef"):
            raise ValueError("Unsupported model descriptor")
        relative = "blobs/sha256-"+hexdigest
        blob = options.models.resolve()/relative
        if blob.stat().st_size != layer["size"] or hash_file(blob) != hexdigest:
            raise ValueError("Stored model blob differs from manifest")
        mounts.append((blob,relative))
    args = ["run","--detach","--rm","--pull=never","--network=none","--read-only","--cap-drop=ALL",
            "--security-opt=no-new-privileges","--pids-limit=192","--memory=24g","--cpus=6","--user=65534:65534",
            "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=192m,mode=1777","--tmpfs=/models:rw,noexec,nosuid,nodev,size=32m,mode=1777",
            "--env=HOME=/tmp","--env=OLLAMA_HOST=127.0.0.1:11434","--env=OLLAMA_NO_CLOUD=1","--env=OLLAMA_NOPRUNE=1",
            "--env=OLLAMA_MODELS=/models","--env=OLLAMA_CONTEXT_LENGTH=8192","--env=OLLAMA_NUM_PARALLEL=1",
            "--env=OLLAMA_KEEP_ALIVE=20m","--env=OLLAMA_MAX_LOADED_MODELS=1"]
    for blob,relative in mounts:
        args += ["--mount","type=bind,source="+str(blob)+",target=/models/"+relative+",readonly"]
    cid=docker(*args,image)
    print(cid,flush=True)
    # Warming loads the pinned weights without generating a model response.
    import time
    try:
        for _ in range(30):
            check = subprocess.run([*DOCKER,"exec","-i",cid,"/opt/node","/opt/http.mjs"],input=b'{"path":"/api/tags"}',capture_output=True)
            if check.returncode==0: break
            time.sleep(1)
        else: raise RuntimeError("Isolated Ollama did not become ready")
        warm={"path":"/api/generate","body":{"model":"article11:3.0","prompt":"","stream":False,"keep_alive":"20m","options":{"num_ctx":8192,"num_gpu":0,"num_thread":6}}}
        subprocess.run([*DOCKER,"exec","-i",cid,"/opt/node","/opt/http.mjs"],input=json.dumps(warm).encode(),check=True,stdout=subprocess.DEVNULL,timeout=240)
    except BaseException:
        subprocess.run([*DOCKER,"stop",cid],capture_output=True)
        raise

if __name__ == "__main__":
    main()
