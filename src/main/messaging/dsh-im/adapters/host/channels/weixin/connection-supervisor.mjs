import { ConnectionMonitor } from '../shared/connection-supervisor.mjs';
import { createWeixinDiagnostics } from '../../../../src/channels/weixin/connection-error.mjs';

export class ConnectionSupervisor extends ConnectionMonitor {
  constructor(options) {
    const { controller, logger = console } = options;
    const diagnostics = options.diagnostics ?? createWeixinDiagnostics({ logger });
    super(options, {
      prefix: 'dsh-weixin',
      unit: 'accounts',
      async reportFailure(error) {
        if (typeof controller.reportRestoreFailure === 'function') {
          try {
            await controller.reportRestoreFailure(error);
            return;
          } catch {
            // Fall back to the channel's diagnostic sink if the controller cannot record it.
          }
        }
        diagnostics.report(error, {
          operation: 'connection.restore', stage: 'connection.start', code: 'connection-start-failed', automatic: true,
        });
      },
    });
  }
}

export function createConnectionSupervisor(options) {
  return new ConnectionSupervisor(options);
}
