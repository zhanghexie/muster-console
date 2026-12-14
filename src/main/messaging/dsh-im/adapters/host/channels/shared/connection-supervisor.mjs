const DEFAULT_RETRY_DELAYS_MS = Object.freeze([250, 1_000, 3_000, 5_000, 10_000, 30_000]);

function retryDelays(value) {
  if (!Array.isArray(value) || value.length === 0) return [...DEFAULT_RETRY_DELAYS_MS];
  const valid = value.filter((delay) => Number.isFinite(delay) && delay >= 0);
  return valid.length > 0 ? valid : [...DEFAULT_RETRY_DELAYS_MS];
}

// The same retry loop owns the ready promise, timers and shutdown barrier for all transports.
export class ConnectionMonitor {
  #policy;
  #controller;
  #logger;
  #retryDelays;
  #healthyIntervalMs;
  #setTimeout;
  #clearTimeout;
  #timer = null;
  #running = null;
  #retryIndex = 0;
  #closed = false;
  #started = false;
  #ready;
  #resolveReady;

  constructor({
    controller,
    logger = console,
    retryDelaysMs,
    healthyIntervalMs = 15_000,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
  }, policy) {
    if (!controller || typeof controller.initialize !== 'function' || typeof controller.status !== 'function') {
      throw new TypeError(policy.invalidController ?? 'ConnectionSupervisor requires a controller');
    }
    this.#policy = policy;
    this.#controller = controller;
    this.#logger = logger;
    this.#retryDelays = retryDelays(retryDelaysMs);
    this.#healthyIntervalMs = Number.isFinite(healthyIntervalMs) && healthyIntervalMs >= 0
      ? healthyIntervalMs : 15_000;
    this.#setTimeout = setTimeoutImpl;
    this.#clearTimeout = clearTimeoutImpl;
    this.#ready = new Promise((resolve) => {
      this.#resolveReady = resolve;
    });
  }

  get ready() {
    return this.#ready;
  }

  start() {
    if (this.#started || this.#closed) return this;
    this.#started = true;
    this.#schedule(0);
    return this;
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#timer !== null) this.#clearTimeout(this.#timer);
    this.#timer = null;
    await this.#running?.catch(() => undefined);
    this.#resolveReady?.(null);
    this.#resolveReady = null;
  }

  #schedule(delayMs) {
    if (this.#closed) return;
    this.#timer = this.#setTimeout(() => {
      this.#timer = null;
      void this.#run();
    }, delayMs);
    this.#timer?.unref?.();
  }

  async #run() {
    if (this.#closed || this.#running) return;
    const operation = this.#reconcile();
    this.#running = operation;
    try {
      await operation;
    } finally {
      if (this.#running === operation) this.#running = null;
    }
  }

  #nextDelay() {
    return this.#retryDelays[Math.min(this.#retryIndex++, this.#retryDelays.length - 1)];
  }

  async #reconcile() {
    const { prefix, readStatus, totals, reportFailure, unit = 'bots', retry = 'retrying' } = this.#policy;
    try {
      if (this.#closed) return;
      const initial = await this.#controller.initialize();
      if (this.#closed) return;
      const status = readStatus ? await this.#controller.status() : initial;
      this.#resolveReady?.(status);
      this.#resolveReady = null;
      const { configured, connected } = totals ? totals(status) : status.totals;
      if (connected < configured) {
        const delay = this.#nextDelay();
        this.#logger.warn?.(`[${prefix}] ${connected}/${configured} ${unit} connected; ${retry} in ${delay}ms`);
        this.#schedule(delay);
        return;
      }
      this.#retryIndex = 0;
      this.#schedule(this.#healthyIntervalMs);
    } catch (error) {
      if (this.#closed) return;
      const delay = this.#nextDelay();
      if (reportFailure) {
        await reportFailure(error);
      } else {
        const message = this.#policy.failure ?? 'connection reconciliation failed';
        this.#logger.warn?.(`[${prefix}] ${message}; ${retry} in ${delay}ms`, error);
      }
      this.#schedule(delay);
    }
  }
}

export class TokenConnectionSupervisor extends ConnectionMonitor {
  constructor(options) {
    if (!options.channel) throw new TypeError('TokenConnectionSupervisor requires a channel');
    super(options, {
      prefix: `dsh-im:${options.channel}`,
      invalidController: 'TokenConnectionSupervisor requires a controller',
    });
  }
}

export function createTokenConnectionSupervisor(options) {
  return new TokenConnectionSupervisor(options);
}
