/** The append-only bank: `bank/<family>/<id>.case.json` and `bank/INDEX.json`. */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCase, type OracleCase } from '../case/schema';

export const ORACLE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface BankIndex {
  schema: 'scene-oracle/bank@1';
  /** `cluster` is the fingerprint a regression case was banked for. */
  cases: { family: string; id: string; cluster?: string }[];
  closures: unknown[];
}

export function bankIndex(): BankIndex {
  return JSON.parse(readFileSync(resolve(ORACLE_DIR, 'bank/INDEX.json'), 'utf8')) as BankIndex;
}

export function loadCaseFile(path: string): OracleCase {
  return validateCase(JSON.parse(readFileSync(path, 'utf8')));
}

export const bankPath = (family: string, id: string): string =>
  resolve(ORACLE_DIR, `bank/${family}/${id}.case.json`);

export const bankCases = (): OracleCase[] =>
  bankIndex().cases.map((e) => loadCaseFile(bankPath(e.family, e.id)));
