// rename x a required-field validator: the workflows stage reads every validator's parameters, its error message
// included, and scans them for field references, but does not keep the message. The row says that, never that the
// messages are not read.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { RENAME_VALIDATOR_CONSEQUENCE, RENAME_VALIDATOR_SUMMARY } from '../../src/impact/change-rename';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('rename x a validator: what the app does with its error message', () => {
  it('Start work (Severity): the parenthesis says the app does not keep validator error messages', () => {
    const row = all(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(row).toMatchObject({ effect: 'COSMETIC', rule: 'F-05', consequence: RENAME_VALIDATOR_CONSEQUENCE, summary: RENAME_VALIDATOR_SUMMARY });
    expect(row.consequence).toContain("keeps the old name (the app does not keep validator error messages)");
    expect(row.consequence).not.toContain('are not read');
  });
});
