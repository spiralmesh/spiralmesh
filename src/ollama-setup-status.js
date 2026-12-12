// This is a diagnostic of the current shell. The workspace separately verifies
// the running service, its listener, and the two model identities.
const supportedHosts = new Set([
  '127.0.0.1:11434', 'http://127.0.0.1:11434',
  'localhost:11434', 'http://localhost:11434',
]);

export function ollamaSetupStatus(environment = process.env) {
  // Read by name. Enumerating even the Ollama-prefixed variables can expose
  // credentials. Each value goes directly into a fixed classification.
  const host = environment.OLLAMA_HOST;
  const models = environment.OLLAMA_MODELS;
  const cloud = environment.OLLAMA_NO_CLOUD;
  let hostSetting = 'unset';
  if (host) hostSetting = supportedHosts.has(host) ? 'standard_loopback' : 'other';
  let noCloudSetting = 'unset';
  if (cloud) noCloudSetting = ['1', 'true'].includes(cloud.toLowerCase()) ? 'requested' : 'other';
  return {
    hostSetting,
    modelsDirectorySetting: models ? 'configured' : 'default',
    noCloudSetting,
  };
}
