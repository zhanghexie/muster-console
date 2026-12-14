import { ConnectionMonitor } from '../shared/connection-supervisor.mjs';

export class ConnectionSupervisor extends ConnectionMonitor {
  constructor(options) {
    super(options, { prefix: 'dsh-im:qq' });
  }
}

export function createConnectionSupervisor(options) {
  return new ConnectionSupervisor(options);
}
