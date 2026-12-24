import { describe, expect, it } from 'vitest';
import { NLActionExecutor } from './nl-action-executor';

describe('a timed wait', () => {
  it('succeeds without any element to search for', async () => {
    const result = await new NLActionExecutor().execute({ instruction: 'wait 20 ms' });

    expect(result.success).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(10);
  });

  it('is refused when it outlasts the action timeout', async () => {
    const result = await new NLActionExecutor().execute({
      instruction: 'wait 2 seconds',
      timeout: 100,
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('UB-VALIDATION-ERROR');
  });
});
