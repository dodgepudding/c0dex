export type DiagnosticCategory = 'authentication' | 'rate_limit' | 'context_length' | 'model_not_found' | 'network' | 'core_disconnected' | 'permission' | 'configuration' | 'busy' | 'unknown';
export type DiagnosticSource = 'app' | 'core' | 'rpc' | 'http' | 'renderer' | 'recovery';
export interface DiagnosticInput {
  level: 'info' | 'warn' | 'error';
  source: DiagnosticSource;
  message: string;
  details?: string;
  method?: string;
  requestId?: string;
  providerId?: string;
  model?: string;
  httpStatus?: number;
  threadId?: string;
  turnId?: string;
}
export interface DiagnosticRecord extends DiagnosticInput {
  id: string;
  at: string;
  category: DiagnosticCategory;
  retryable: boolean;
}
export interface RuntimeHealth {
  status: 'starting' | 'connected' | 'disconnected' | 'recovering';
  lastConnectedAt?: string;
  lastErrorId?: string;
}
export interface DiagnosticSnapshot { storageError?: string; logDirectory: string; entries: DiagnosticRecord[]; runtime: RuntimeHealth }
export interface ServiceProbeResult { ok: boolean; httpStatus?: number; elapsedMs: number; requestId?: string; diagnosticId: string; message: string }
export interface RecoveryResult { threadId?: string; recovered: boolean }
