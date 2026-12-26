/** Public desktop surface. A provider's credential, session token and vault contents never enter status. */
export interface SyncSelection {
  preferences: boolean;
  models: boolean;
  keys: string[];
}
export interface SyncProviderChoice {
  id: string;
  name: string;
  localKey: boolean;
  cloudKey: boolean;
  localModels: number;
  cloudModels: number;
  excluded?: boolean;
  /** A validated custom host, without credentials or a path. */
  customHost?: string;
  differentAddress?: boolean;
}
export interface SyncItem {
  id: string;
  title: string;
  local: string;
  cloud: string;
  action: 'upload' | 'restore' | 'deleteLocal' | 'deleteCloud' | 'conflict';
  /** Choosing an address also selects the key on that side, including an empty key. */
  differentAddress?: boolean;
}
export interface SyncPreview {
  ticket: string;
  changes: SyncItem[];
  retainedProviders?: string[];
  /** Only exposed by the explicit first-enable or key rotation command. */
  recoveryCode?: string;
  removingDevice?: string;
  requirePassword?: boolean;
  removingKey?: string;
}
export interface AccountStatus {
  origin: string;
  managedOrigin: boolean;
  email?: string;
  device?: string;
  approvalCode?: string;
  passwordEnabled?: boolean;
  devices: Array<{ id: string; label: string; seen: number; trusted: boolean }>;
  state: 'signedOut' | 'empty' | 'locked' | 'ready' | 'offline';
  selection: SyncSelection;
  providers: SyncProviderChoice[];
  paused: boolean;
  enabled: boolean;
  lastSync?: number;
  needsReview?: boolean;
  canUndo?: boolean;
  error?: string;
}
export type AccountAction =
  | { type: 'status' | 'refresh' | 'logout' | 'disconnect' | 'undo' | 'pause' }
  | { type: 'code'; email: string; origin?: string; purpose?: 'register' | 'reset' | 'change' | 'legacy' }
  | { type: 'passwordLogin'; email: string; password: string; label: string; origin?: string }
  | { type: 'register'; email: string; password: string; code: string; label: string; origin?: string }
  | { type: 'resetPassword'; email: string; password: string; code: string; label: string; origin?: string; discardCloud: true }
  | { type: 'setPassword'; password: string; code: string }
  | { type: 'login'; email: string; code: string; label: string; origin?: string }
  | { type: 'recover'; code: string }
  | { type: 'approve'; device: string; code: string }
  | { type: 'removeKey'; provider: string }
  | { type: 'revoke'; device: string }
  | { type: 'preview'; selection: SyncSelection }
  | { type: 'apply'; ticket: string; conflicts: Record<string, 'local' | 'cloud'>; savedCode: boolean; password?: string }
  | { type: 'delete'; code: string };
export type AccountResult = { ok: true; status: AccountStatus; preview?: SyncPreview } |
  { ok: false; error: string; status?: AccountStatus };

export const MIN_ACCOUNT_PASSWORD_LENGTH = 15;
export const MAX_ACCOUNT_PASSWORD_LENGTH = 256;
export function validNewAccountPassword(input: string, email: string): boolean {
  const value = input.normalize('NFC');
  const lower = value.trim().toLowerCase();
  if (input.length > MAX_ACCOUNT_PASSWORD_LENGTH || [...value].length < MIN_ACCOUNT_PASSWORD_LENGTH ||
      !lower || lower === email.trim().toLowerCase() || new Set(lower).size <= 1) return false;
  return !/^(?:(?:password|qwerty|letmein|muster|abc|1234567890)+[\d!@#$]*|(?:0123456789|1234567890){1,2}\d*|123456789[0-9]*)$/.test(lower);
}

/** Opaque, process-local handles for saved model credentials. */
export const MODEL_KEY_REF = 'muster-key:v1:';
export function isModelKeyRef(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(MODEL_KEY_REF);
}
