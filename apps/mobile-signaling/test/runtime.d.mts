export function startLocalRendezvous(key: string | undefined, options?: {
  observe?: boolean;
  hosted?: boolean;
  registrationLimit?: number;
}): Promise<{
  origin: string;
  close(): Promise<void>;
}>;
