import { describe, expect, it } from 'vitest';
import { STAGE_RUNNERS } from '../../src/crawl/registry';
import { STAGES } from '../../src/model/types';

describe('STAGE_RUNNERS', () => {
  it('has one runner per stage, in STAGES order', () => {
    expect(STAGE_RUNNERS.map((r) => r.stage)).toEqual([...STAGES]);
  });

  it('only needs stages that run earlier', () => {
    STAGE_RUNNERS.forEach((runner, i) => {
      for (const need of runner.needs) {
        expect(STAGE_RUNNERS.findIndex((r) => r.stage === need), `${runner.stage} needs ${need}`).toBeLessThan(i);
      }
    });
  });
});
