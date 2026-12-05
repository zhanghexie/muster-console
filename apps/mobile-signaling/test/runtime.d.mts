export function startLocalRendezvous(key: string, options?: { observe?: boolean }): Promise<{
  origin: string;
  close(): Promise<void>;
}>;
