import { ConnectionMonitor } from '../shared/connection-supervisor.mjs';

function totals(status) {
  const configured = Number.isInteger(status?.totals?.configured)
    ? status.totals.configured
    : (Array.isArray(status?.bots) ? status.bots.length : 0);
  const connected = Number.isInteger(status?.totals?.connected)
    ? status.totals.connected
    : (Array.isArray(status?.bots)
      ? status.bots.filter((bot) => bot?.connected === true).length
      : 0);
  return { configured, connected };
}

export class ConnectionSupervisor extends ConnectionMonitor {
  constructor(options) {
    // Feishu reports live connections separately, after the initial restore.
    super(options, {
      prefix: 'dsh-feishu',
      readStatus: true,
      totals,
      retry: 'retrying automatically',
      failure: 'Bot connection reconciliation failed',
    });
  }
}

export function createConnectionSupervisor(options) {
  return new ConnectionSupervisor(options);
}
