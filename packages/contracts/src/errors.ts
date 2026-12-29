/** Thrown by a port whose owning lane has not shipped yet (§12.1). */
export class PortNotImplementedError extends Error {
  readonly port: string;
  readonly method: string;
  readonly lane: string;

  constructor(port: string, method: string, lane: string) {
    super(`${port}.${method} is not implemented yet (owned by ${lane})`);
    this.name = 'PortNotImplementedError';
    this.port = port;
    this.method = method;
    this.lane = lane;
  }
}

/** Stand-in that satisfies a port's type and fails loudly on the first call. */
export function createUnimplementedPort<T extends object>(portName: string, lane: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      // Runtimes probe these on any object: a callable `then` would make `await port` throw.
      if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') return undefined;
      return () => {
        throw new PortNotImplementedError(portName, property, lane);
      };
    },
  });
}
