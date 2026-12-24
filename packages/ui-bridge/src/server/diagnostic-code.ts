/**
 * The answer to `GET /diagnostics/:code`, shared by the in-process and the
 * relay handler sets: the catalog ships with the SDK, so neither asks a page.
 */

import {
  diagnosticCatalogEntry,
  mapInternalErrorCode,
  type DiagnosticCatalogEntry,
} from '../diagnostics';
import type { APIResponse } from './types';

export function diagnosticCodeResponse(code: string): APIResponse<DiagnosticCatalogEntry> {
  const entry = diagnosticCatalogEntry(code);
  if (entry) return { success: true, data: entry, timestamp: Date.now() };
  return {
    success: false,
    error: `Unknown diagnostic code: ${code}. See GET /diagnostics/catalog for the full catalog.`,
    code: mapInternalErrorCode('NOT_FOUND'),
    timestamp: Date.now(),
  };
}
