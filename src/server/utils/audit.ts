import { store, type AuditEntry } from '../db/store.ts';

export type AuditInput = AuditEntry;

export function logAudit(input: AuditInput): Promise<void> {
  return store.logAudit(input);
}
