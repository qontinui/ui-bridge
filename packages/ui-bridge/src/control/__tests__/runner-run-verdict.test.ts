/**
 * `runnerRunVerdict` reads one run-level verdict off a payload of the runner's
 * unified workflow engine (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2):
 * an explicit `outcome` wins; a failed / errored run or a boolean
 * `success: false` is `failed`; anything else is `unknown(not_reported)`.
 */

import { describe, it, expect } from 'vitest';
import { runnerRunStatus, runnerRunVerdict, startedRunVerdict } from '../runner-run-verdict';

const one = (outcome: 'passed' | 'failed' | 'unknown') => ({
  passed: outcome === 'passed' ? 1 : 0,
  failed: outcome === 'failed' ? 1 : 0,
  unknown: outcome === 'unknown' ? 1 : 0,
});

describe('runnerRunVerdict', () => {
  it('passes through an explicit passed / failed outcome', () => {
    expect(runnerRunVerdict({ outcome: 'passed', status: 'completed' })).toEqual({
      outcome: 'passed',
      outcomeCounts: one('passed'),
      unknownCodes: [],
    });
    expect(runnerRunVerdict({ outcome: 'failed', status: 'completed' })).toEqual({
      outcome: 'failed',
      outcomeCounts: one('failed'),
      unknownCodes: [],
    });
  });

  it("keeps an explicit unknown's valid code, and reads an unknown code as not_reported", () => {
    expect(runnerRunVerdict({ outcome: 'unknown', code: 'no_results' }).unknownCodes).toEqual([
      'no_results',
    ]);
    expect(runnerRunVerdict({ outcome: 'unknown', code: 'made_up' })).toEqual({
      outcome: 'unknown',
      outcomeCounts: one('unknown'),
      unknownCodes: ['not_reported'],
    });
  });

  it('reads a failed or errored status as failed', () => {
    expect(runnerRunVerdict({ status: 'failed' }).outcome).toBe('failed');
    expect(runnerRunVerdict({ status: 'error' }).outcome).toBe('failed');
  });

  it('reads a completed run whose boolean success is false as failed', () => {
    expect(runnerRunVerdict({ status: 'completed', success: false })).toEqual({
      outcome: 'failed',
      outcomeCounts: one('failed'),
      unknownCodes: [],
    });
  });

  it('reads a completed status with no verdict, or a running run, as unknown(not_reported)', () => {
    for (const payload of [
      { status: 'completed' },
      { status: 'completed', success: true },
      { status: 'running' },
      {},
    ]) {
      expect(runnerRunVerdict(payload)).toEqual({
        outcome: 'unknown',
        outcomeCounts: one('unknown'),
        unknownCodes: ['not_reported'],
      });
    }
  });

  it('settles a contradiction before believing an explicit passed outcome', () => {
    for (const payload of [
      { outcome: 'passed', status: 'failed' },
      { outcome: 'passed', status: 'error' },
      { outcome: 'passed', status: 'completed', success: false },
    ]) {
      expect(runnerRunVerdict(payload)).toEqual({
        outcome: 'failed',
        outcomeCounts: one('failed'),
        unknownCodes: [],
      });
    }
    for (const status of ['running', 'pending', 'in_progress']) {
      expect(runnerRunVerdict({ outcome: 'passed', status })).toEqual({
        outcome: 'unknown',
        outcomeCounts: one('unknown'),
        unknownCodes: ['not_reported'],
      });
    }
  });

  it('reads a cancelled or stopped run as not established, failed only if it says so', () => {
    for (const status of ['cancelled', 'stopped']) {
      expect(runnerRunVerdict({ status, outcome: 'passed' })).toEqual({
        outcome: 'unknown',
        outcomeCounts: one('unknown'),
        unknownCodes: ['not_attempted_by_policy'],
      });
      expect(runnerRunVerdict({ status })).toEqual({
        outcome: 'unknown',
        outcomeCounts: one('unknown'),
        unknownCodes: ['not_attempted_by_policy'],
      });
      expect(runnerRunVerdict({ status, outcome: 'failed' }).outcome).toBe('failed');
    }
  });

  it('startedRunVerdict reads a start answer as failed or unknown(not_reported) only', () => {
    expect(startedRunVerdict({ status: 'completed', outcome: 'passed' }).unknownCodes).toEqual([
      'not_reported',
    ]);
    expect(startedRunVerdict({ status: 'completed', outcome: 'passed' }).outcome).toBe('unknown');
    expect(startedRunVerdict({ status: 'failed' }).outcome).toBe('failed');
  });

  it("runnerRunStatus maps the runner's statuses, `complete` included", () => {
    expect(runnerRunStatus('complete')).toBe('completed');
    expect(runnerRunStatus('in_progress')).toBe('running');
    expect(runnerRunStatus('stopped')).toBe('cancelled');
    expect(runnerRunStatus('nonsense')).toBe('pending');
    expect(runnerRunStatus(undefined)).toBe('pending');
    // A finished run with no explicit outcome still has no verdict.
    expect(runnerRunVerdict({ status: 'complete' }).unknownCodes).toEqual(['not_reported']);
  });

  it('believes an explicit passed only from a run whose status maps to completed', () => {
    for (const status of ['complete', 'completed', 'success']) {
      expect(runnerRunVerdict({ status, outcome: 'passed' }).outcome).toBe('passed');
    }
    for (const status of ['queued', 'paused', undefined, 'nonsense']) {
      expect(runnerRunVerdict({ status, outcome: 'passed' })).toEqual({
        outcome: 'unknown',
        outcomeCounts: one('unknown'),
        unknownCodes: ['not_reported'],
      });
    }
    // The US spelling of a cancelled run is a cancelled run.
    expect(runnerRunVerdict({ status: 'canceled', outcome: 'passed' }).unknownCodes).toEqual([
      'not_attempted_by_policy',
    ]);
    expect(runnerRunStatus('canceled')).toBe('cancelled');
    expect(runnerRunStatus('queued')).toBe('pending');
    // An explicit failure is believed whatever the status.
    expect(runnerRunVerdict({ status: 'queued', outcome: 'failed' }).outcome).toBe('failed');
  });
});
