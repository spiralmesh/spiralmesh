// The local model service SPIRALMESH uses. By default it is the standard Ollama service on literal loopback.
// SPIRALMESH_LOCAL_PORT points SPIRALMESH at a separate Ollama service of the same signed runtime on another loopback
// port, for a PC whose graphics card also serves other local models. Only the port changes: the address stays
// 127.0.0.1, the listener must be the signed Ollama executable (attested at every qualification), and model pins,
// consent and scope checks are unchanged. Read once at startup.
const STANDARD_PORT = 11433 + 1;

export function localPortFrom(value) {
  if (value === undefined || value === '') return STANDARD_PORT;
  if (!/^[0-9]{4,5}$/.test(value)) throw new Error('SPIRALMESH_LOCAL_PORT must be a port number.');
  const port = Number(value);
  if (port < 1024 || port > 65535) throw new Error('SPIRALMESH_LOCAL_PORT must be between 1024 and 65535.');
  return port;
}

export const LOCAL_PORT = localPortFrom(process.env.SPIRALMESH_LOCAL_PORT);
export const LOCAL_BASE_URL = 'http://127.0.0.1:' + LOCAL_PORT;
export const LOCAL_ORIGIN = 'http://loopback:' + LOCAL_PORT;
export const STANDARD_LOCAL_BASE_URL = 'http://127.0.0.1:' + STANDARD_PORT;

// Optional GPU layer caps per local model role, for a GPU shared with other local models. Unset, the runtime decides.
export function gpuLayersFor(role) {
  const value = process.env[role === 'review' ? 'SPIRALMESH_REVIEW_GPU_LAYERS' : 'SPIRALMESH_BUILD_GPU_LAYERS'];
  return value !== undefined && /^[0-9]{1,3}$/.test(value) ? { num_gpu: Number(value) } : {};
}
