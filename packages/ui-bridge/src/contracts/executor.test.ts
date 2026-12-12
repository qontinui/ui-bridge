/**
 * Contract Executor & Validator Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mock } from 'vitest';
import { validateContractConfig } from './validator';
import { CONTRACT_CONFIG_VERSION } from './types';
import type { VerificationContract, ContractCondition } from './types';
import { getGlobalSpecStore, resetGlobalSpecStore } from '../specs/store';
import type { SpecConfig, SpecAssertion, SpecAssertionResult } from '../specs/types';
import type { SpecExecutor } from '../specs/executor';
import type { AssertionOutcome } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';

// We need a mock that behaves like a class with configurable assertion results.
// Store the mock executeAssertion/executeGroup functions so tests can override them.
let mockExecuteAssertion: Mock<SpecExecutor['executeAssertion']>;
let mockExecuteGroup: Mock<SpecExecutor['executeGroup']>;

vi.mock('../specs/executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../specs/executor')>();
  // Use a real class so `new SpecExecutor()` works
  const MockSpecExecutor = class {
    updateElements = vi.fn();
    executeAssertion(...args: Parameters<SpecExecutor['executeAssertion']>) {
      return mockExecuteAssertion(...args);
    }
    executeGroup(...args: Parameters<SpecExecutor['executeGroup']>) {
      return mockExecuteGroup(...args);
    }
  };
  // The fold is the real one: only the assertion machinery is mocked.
  return { ...actual, SpecExecutor: MockSpecExecutor };
});

// Import ContractExecutor AFTER the mock is set up
import { ContractExecutor } from './executor';

// =============================================================================
// ContractExecutor
// =============================================================================

describe('ContractExecutor', () => {
  let executor: ContractExecutor;

  /** A spec result whose underlying assertion answered `outcome`. */
  const specResult = (outcome: AssertionOutcome, code?: UnknownCode): SpecAssertionResult => ({
    assertionId: 'mock',
    severity: 'info',
    category: 'element-presence',
    skipped: false,
    result: {
      outcome,
      ...(code ? { code } : {}),
      target: 'mock',
      targetDescription: 'mock element',
      expected: true,
      actual: outcome === 'unknown' ? undefined : outcome === 'passed',
      ...(outcome === 'failed' ? { failureReason: 'Failed' } : {}),
      durationMs: 0,
      timestamp: 0,
    },
  });

  const passingResult = specResult('passed');
  const failingResult = specResult('failed');
  const skippedResult: SpecAssertionResult = {
    assertionId: 'mock',
    severity: 'info',
    category: 'element-presence',
    skipped: true,
    skipReason: 'condition_not_met',
    result: null,
  };

  beforeEach(() => {
    resetGlobalSpecStore();
    mockExecuteAssertion = vi
      .fn<SpecExecutor['executeAssertion']>()
      .mockResolvedValue(passingResult);
    mockExecuteGroup = vi.fn<SpecExecutor['executeGroup']>().mockResolvedValue({
      groupId: 'g1',
      groupName: 'Test Group',
      assertionResults: [passingResult],
      outcome: 'passed',
      outcomeCounts: { passed: 1, failed: 0, unknown: 0 },
      unknownCodes: [],
      skippedCount: 0,
      durationMs: 10,
      timestamp: Date.now(),
    });
    executor = new ContractExecutor();
    // Every contract this suite runs must answer the outcome its own counts
    // fold to — checked on every return path, not only where a test names it.
    const execute = executor.execute.bind(executor);
    executor.execute = async (...args: Parameters<ContractExecutor['execute']>) => {
      const result = await execute(...args);
      const { passed, failed, unknown } = result.outcomeCounts;
      const folded: AssertionOutcome =
        failed > 0 ? 'failed' : unknown > 0 || passed === 0 ? 'unknown' : 'passed';
      expect(result.outcome, 'outcome must equal the fold of outcomeCounts').toBe(folded);
      return result;
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeAssertion(id = 'a1'): SpecAssertion {
    return {
      id,
      description: 'Test assertion',
      category: 'element-presence',
      severity: 'info',
      target: { type: 'elementId', elementId: 'el1' },
      assertionType: 'visible',
      source: 'manual',
      reviewed: true,
      enabled: true,
    };
  }

  function makeCondition(overrides: Partial<ContractCondition> = {}): ContractCondition {
    return {
      id: 'cond-1',
      description: 'Test condition',
      check: {
        type: 'assertion',
        assertion: makeAssertion(),
      },
      onFailure: 'fail',
      ...overrides,
    };
  }

  function makeContract(overrides: Partial<VerificationContract> = {}): VerificationContract {
    return {
      id: 'contract-1',
      name: 'Test Contract',
      description: 'A test contract',
      version: '1.0.0',
      preconditions: [],
      verification: {
        type: 'inline',
        assertions: [makeAssertion()],
      },
      postconditions: [],
      ...overrides,
    };
  }

  const apiCondition = (onFailure: ContractCondition['onFailure'] = 'fail'): ContractCondition =>
    makeCondition({
      check: {
        type: 'api',
        endpoint: 'http://localhost:3000/health',
        method: 'GET',
        expectedStatus: 200,
      },
      onFailure,
    });

  describe('execute with inline verification', () => {
    it('passes when pre passes, verification runs, and post passes', async () => {
      const contract = makeContract({
        preconditions: [makeCondition()],
        postconditions: [makeCondition({ id: 'post-1' })],
      });

      const result = await executor.execute(contract);
      expect(result.outcome).toBe('passed');
      expect(result.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 0 });
      expect(result.unknownCodes).toEqual([]);
      expect(result.preconditionResults[0].outcome).toBe('passed');
      expect(result.postconditionResults?.[0].outcome).toBe('passed');
      expect(result.skipped).toBe(false);
      expect(result.verificationResults).not.toBeNull();
    });

    it('a contract with no preconditions and one passing assertion is passed', async () => {
      const result = await executor.execute(makeContract());
      expect(result.preconditionResults).toEqual([]);
      expect(result.outcome).toBe('passed');
      expect(result.unknownCodes).toEqual([]);
    });

    it('every verification assertion skipped is unknown(no_results)', async () => {
      mockExecuteAssertion.mockResolvedValue(skippedResult);
      const result = await executor.execute(
        makeContract({
          verification: { type: 'inline', assertions: [makeAssertion('a'), makeAssertion('b')] },
          postconditions: [makeCondition({ id: 'post-1' })],
        })
      );
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.skippedCount).toBe(2);
      // Postconditions run only when the verification folded `passed`.
      expect(result.postconditionResults).toBeNull();
    });

    it('an empty inline verification is unknown(no_results)', async () => {
      const result = await executor.execute(
        makeContract({ verification: { type: 'inline', assertions: [] } })
      );
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.verificationResults).toEqual([]);
    });

    it('an unknown verification assertion makes the contract unknown, not failed', async () => {
      mockExecuteAssertion.mockResolvedValue(specResult('unknown', 'producer_not_run'));
      const result = await executor.execute(makeContract());
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['producer_not_run']);
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 1 });
    });

    it('a failed verification assertion makes the contract failed', async () => {
      mockExecuteAssertion.mockResolvedValue(failingResult);
      const result = await executor.execute(makeContract());
      expect(result.outcome).toBe('failed');
      expect(result.postconditionResults).toBeNull();
    });
  });

  describe('preconditions', () => {
    it('onFailure=skip that fails skips the contract as unknown(not_attempted_by_policy)', async () => {
      mockExecuteAssertion.mockResolvedValue(failingResult);

      const contract = makeContract({
        preconditions: [makeCondition({ onFailure: 'skip' })],
      });

      const result = await executor.execute(contract);
      expect(result.skipped).toBe(true);
      expect(result.verificationResults).toBeNull();
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['not_attempted_by_policy']);
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 1 });
      expect(result.preconditionResults[0].skippedContract).toBe(true);
    });

    it('onFailure=fail that fails makes the contract failed', async () => {
      mockExecuteAssertion.mockResolvedValue(failingResult);

      const contract = makeContract({
        preconditions: [makeCondition({ onFailure: 'fail' })],
      });

      const result = await executor.execute(contract);
      expect(result.preconditionResults[0].outcome).toBe('failed');
      expect(result.verificationResults).toBeNull();
      expect(result.outcome).toBe('failed');
      expect(result.unknownCodes).toEqual([]);
      // The deciding condition is in the counts, so they fold to the outcome.
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 1, unknown: 0 });
    });

    it('a precondition whose assertion was skipped is unknown(not_attempted_by_policy), and so is the contract', async () => {
      mockExecuteAssertion.mockResolvedValueOnce(skippedResult);

      const result = await executor.execute(
        makeContract({ preconditions: [makeCondition({ onFailure: 'fail' })] })
      );
      const condition = result.preconditionResults[0];
      expect(condition.outcome).toBe('unknown');
      expect(condition.code).toBe('not_attempted_by_policy');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['not_attempted_by_policy']);
      expect(result.verificationResults).toBeNull();
    });

    it('a gating precondition that is unknown carries its own code', async () => {
      mockExecuteAssertion.mockResolvedValueOnce(specResult('unknown', 'input_missing'));
      const result = await executor.execute(
        makeContract({ preconditions: [makeCondition({ onFailure: 'fail' })] })
      );
      expect(result.preconditionResults[0].code).toBe('input_missing');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['input_missing']);
    });

    it('onFailure=warn that fails adds a warning and verification decides', async () => {
      mockExecuteAssertion.mockResolvedValueOnce(failingResult);

      const contract = makeContract({
        preconditions: [makeCondition({ onFailure: 'warn', description: 'Warn condition' })],
      });

      const result = await executor.execute(contract);
      expect(result.warnings).toContain('Precondition warning: Warn condition');
      expect(result.verificationResults).not.toBeNull();
      expect(result.outcome).toBe('passed');
    });
  });

  describe('api checks', () => {
    it('a fetch that throws is unknown(producer_failed)', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('connection refused')));
      const result = await executor.execute(makeContract({ preconditions: [apiCondition()] }));
      const condition = result.preconditionResults[0];
      expect(condition.outcome).toBe('unknown');
      expect(condition.code).toBe('producer_failed');
      expect(condition.unknownDetail).toContain('connection refused');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['producer_failed']);
    });

    it('a wrong status stays failed', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 503, ok: false }));
      const result = await executor.execute(makeContract({ preconditions: [apiCondition()] }));
      expect(result.preconditionResults[0].outcome).toBe('failed');
      expect(result.preconditionResults[0].apiResult?.status).toBe(503);
      expect(result.outcome).toBe('failed');
    });

    it('the expected status passes', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200, ok: true }));
      const result = await executor.execute(makeContract({ preconditions: [apiCondition()] }));
      expect(result.preconditionResults[0].outcome).toBe('passed');
      expect(result.outcome).toBe('passed');
    });
  });

  describe('postconditions', () => {
    it('a failing gating postcondition lowers the contract to failed', async () => {
      let callCount = 0;
      mockExecuteAssertion.mockImplementation(async () => {
        callCount++;
        // Calls 1 = precondition (pass), 2 = inline verification (pass), 3 = postcondition (fail)
        if (callCount <= 2) return passingResult;
        return failingResult;
      });

      const contract = makeContract({
        preconditions: [makeCondition()],
        postconditions: [makeCondition({ id: 'post-1', onFailure: 'fail' })],
      });

      const result = await executor.execute(contract);
      expect(result.postconditionResults?.[0].outcome).toBe('failed');
      expect(result.outcome).toBe('failed');
      expect(result.outcomeCounts).toEqual({ passed: 1, failed: 1, unknown: 0 });
    });

    it('an unknown condition whose assertion carried no code is unknown(not_reported)', async () => {
      mockExecuteAssertion.mockResolvedValueOnce(specResult('unknown'));
      const result = await executor.execute(
        makeContract({ preconditions: [makeCondition({ onFailure: 'fail' })] })
      );
      expect(result.preconditionResults[0].outcome).toBe('unknown');
      expect(result.preconditionResults[0].code).toBe('not_reported');
      expect(result.unknownCodes).toEqual(['not_reported']);
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 1 });
    });

    it('a skip postcondition that did not pass does not claim to have skipped the contract', async () => {
      mockExecuteAssertion
        .mockResolvedValueOnce(passingResult)
        .mockResolvedValueOnce(failingResult);
      const result = await executor.execute(
        makeContract({ postconditions: [makeCondition({ id: 'post-1', onFailure: 'skip' })] })
      );
      expect(result.skipped).toBe(false);
      expect(result.outcome).toBe('passed');
      expect(result.postconditionResults?.[0].skippedContract).toBe(false);
    });

    it('an unknown gating postcondition lowers the contract to unknown with its code', async () => {
      mockExecuteAssertion
        .mockResolvedValueOnce(passingResult)
        .mockResolvedValueOnce(skippedResult);
      const result = await executor.execute(
        makeContract({ postconditions: [makeCondition({ id: 'post-1', onFailure: 'fail' })] })
      );
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['not_attempted_by_policy']);
    });

    it('a warn postcondition changes only warnings', async () => {
      mockExecuteAssertion
        .mockResolvedValueOnce(passingResult)
        .mockResolvedValueOnce(failingResult);
      const result = await executor.execute(
        makeContract({
          postconditions: [makeCondition({ id: 'post-1', onFailure: 'warn', description: 'W' })],
        })
      );
      expect(result.outcome).toBe('passed');
      expect(result.warnings).toEqual(['Postcondition warning: W']);
    });
  });

  describe('specGroupRef verification', () => {
    const loadSpec = () => {
      const specConfig: SpecConfig = {
        version: '1.0.0',
        groups: [
          {
            id: 'g1',
            name: 'Test Group',
            description: 'A test group',
            category: 'element-presence',
            assertions: [makeAssertion()],
            source: 'manual',
          },
        ],
      };
      getGlobalSpecStore().load('my-spec', specConfig);
    };

    it('loads the spec from SpecStore and executes the group', async () => {
      loadSpec();
      const contract = makeContract({
        verification: { type: 'specGroupRef', specId: 'my-spec', groupId: 'g1' },
      });

      const result = await executor.execute(contract);
      expect(result.verificationResults).not.toBeNull();
      expect(result.outcome).toBe('passed');
      expect(mockExecuteGroup).toHaveBeenCalled();
    });

    it('a spec not loaded in SpecStore is unknown(producer_not_run), not a throw', async () => {
      const contract = makeContract({
        verification: { type: 'specGroupRef', specId: 'missing-spec', groupId: 'g1' },
      });

      const result = await executor.execute(contract);
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['producer_not_run']);
      expect(result.unknownDetail).toContain('missing-spec');
    });

    it('a group absent from a loaded spec is unknown(no_expectation), not a throw', async () => {
      loadSpec();
      const contract = makeContract({
        verification: { type: 'specGroupRef', specId: 'my-spec', groupId: 'nonexistent-group' },
      });

      const result = await executor.execute(contract);
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_expectation']);
      expect(result.unknownDetail).toContain('nonexistent-group');
      expect(mockExecuteGroup).not.toHaveBeenCalled();
    });
  });
});

// =============================================================================
// validateContractConfig
// =============================================================================

describe('validateContractConfig', () => {
  function makeValidConfig() {
    return {
      version: CONTRACT_CONFIG_VERSION,
      contracts: [
        {
          id: 'c1',
          name: 'Contract 1',
          description: 'A contract',
          version: '1.0.0',
          preconditions: [
            {
              id: 'pre-1',
              description: 'API is up',
              check: {
                type: 'api',
                endpoint: 'http://localhost:3000/health',
                method: 'GET',
                expectedStatus: 200,
              },
              onFailure: 'skip',
            },
          ],
          verification: {
            type: 'inline',
            assertions: [{ id: 'a1' }],
          },
          postconditions: [
            {
              id: 'post-1',
              description: 'Cleanup check',
              check: {
                type: 'assertion',
                assertion: { id: 'a2' },
              },
              onFailure: 'warn',
            },
          ],
        },
      ],
    };
  }

  it('should validate a valid config', () => {
    const result = validateContractConfig(makeValidConfig());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('should reject non-object input', () => {
    const result = validateContractConfig(null);
    expect(result.valid).toBe(false);
    expect(result.errors[0].message).toBe('must be an object');
  });

  it('should reject wrong version', () => {
    const config = makeValidConfig();
    (config as { version: string }).version = '2.0.0';
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === 'version')).toBe(true);
  });

  it('should reject missing contracts array', () => {
    const config = { version: CONTRACT_CONFIG_VERSION };
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === 'contracts')).toBe(true);
  });

  it('should reject contract with missing id', () => {
    const config = makeValidConfig();
    delete (config.contracts[0] as Record<string, unknown>).id;
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('.id'))).toBe(true);
  });

  it('should reject contract with missing name', () => {
    const config = makeValidConfig();
    delete (config.contracts[0] as Record<string, unknown>).name;
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('.name'))).toBe(true);
  });

  it('should reject invalid verification type', () => {
    const config = makeValidConfig();
    (config.contracts[0] as Record<string, unknown>).verification = { type: 'invalid' };
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('verification.type'))).toBe(true);
  });

  it('should reject invalid check type in condition', () => {
    const config = makeValidConfig();
    (config.contracts[0].preconditions[0] as Record<string, unknown>).check = { type: 'invalid' };
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('check.type'))).toBe(true);
  });

  it('should reject invalid onFailure value', () => {
    const config = makeValidConfig();
    (config.contracts[0].preconditions[0] as Record<string, unknown>).onFailure = 'invalid';
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('onFailure'))).toBe(true);
  });

  it('should reject api check with missing endpoint', () => {
    const config = makeValidConfig();
    delete (config.contracts[0].preconditions[0].check as Record<string, unknown>).endpoint;
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('endpoint'))).toBe(true);
  });

  it('should reject api check with invalid method', () => {
    const config = makeValidConfig();
    (config.contracts[0].preconditions[0].check as Record<string, unknown>).method = 'PATCH';
    const result = validateContractConfig(config);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path.includes('method'))).toBe(true);
  });
});
