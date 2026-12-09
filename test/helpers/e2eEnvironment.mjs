/**
 * Carry the shared deadline into isolated Electron fixtures.
 *
 * Also drops ELECTRON_RUN_AS_NODE: when the host shell exports it (IDE or agent
 * runners), Playwright/Electron children inherit it and the Electron binary runs
 * as plain Node, which rejects the debug flags Playwright always injects
 * (`--inspect=0 --remote-debugging-port=0`) — every launch then dies with
 * "Process failed to launch!".
 */
export function e2eEnvironment(parent, deadline) {
  const env = { ...parent, TEST_DEADLINE: String(deadline), NODE_ENV_ELECTRON_VITE: 'development' };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
