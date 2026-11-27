import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { locateTask } from '../../../scripts/hooks/task-hook-lib.mjs';

const cwd = resolve('/work/repo');
const tasks = (p: string) => resolve(cwd, '.kiro/specs', p, 'tasks.md');
const none = () => [];
const specs = (...texts: string[]) => () => texts.map((text, i) => ({ tasksPath: tasks(`s${i}`), text }));

describe('locateTask', () => {
  it('uses event fields first', () => {
    const r = locateTask({ cwd, task_id: '4.2', tasks_file: '.kiro/specs/a/tasks.md' }, { UNINVITED_TASK: `.kiro/specs/b/tasks.md#9` }, specs('- [-] 1 x'));
    expect(r).toEqual({ tasksPath: tasks('a'), taskId: '4.2' });
  });

  it('accepts spec name plus task_name, and ignores unknown fields', () => {
    const r = locateTask({ cwd, spec: 'a', task_name: '4.2 Implement it', extra: { x: 1 } }, {}, none);
    expect(r).toEqual({ tasksPath: tasks('a'), taskId: '4.2' });
  });

  it('ignores event paths outside .kiro/specs and falls through', () => {
    const r = locateTask({ cwd, task_id: '1', tasks_file: '../evil/tasks.md' }, { UNINVITED_TASK: '.kiro/specs/b/tasks.md#2.1' }, none);
    expect(r).toEqual({ tasksPath: tasks('b'), taskId: '2.1' });
    expect(locateTask({ cwd, task_id: '1', tasks_file: 'README.md' }, {}, none)).toBeUndefined();
  });

  it('uses UNINVITED_TASK second and rejects bad values', () => {
    expect(locateTask({ cwd }, { UNINVITED_TASK: '.kiro/specs/b/tasks.md#3' }, none)).toEqual({ tasksPath: tasks('b'), taskId: '3' });
    expect(locateTask({ cwd }, { UNINVITED_TASK: 'nohash' }, none)).toBeUndefined();
    expect(locateTask({ cwd }, { UNINVITED_TASK: '.kiro/specs/b/tasks.md#--x' }, none)).toBeUndefined();
  });

  it('falls back to the single in-progress leaf task', () => {
    const text = '- [ ] 1. Group\n  - [x] 1.1 a\n  - [-] 1.2 b\n- [ ] 2. c\n';
    expect(locateTask({ cwd }, {}, specs(text))).toEqual({ tasksPath: tasks('s0'), taskId: '1.2' });
  });

  it('skips a parent marked in progress (not a leaf)', () => {
    const text = '- [-] 1. Group\n  - [-] 1.1 a\n';
    expect(locateTask({ cwd }, {}, specs(text))?.taskId).toBe('1.1');
  });

  it('returns undefined when none or several match', () => {
    expect(locateTask({ cwd }, {}, specs('- [ ] 1 a\n'))).toBeUndefined();
    expect(locateTask({ cwd }, {}, specs('- [-] 1 a\n- [-] 2 b\n'))).toBeUndefined();
    expect(locateTask({ cwd }, {}, specs('- [-] 1 a\n', '- [-] 1 a\n'))).toBeUndefined();
  });

  it('tolerates non-object events and a throwing reader', () => {
    expect(locateTask(null, {}, none)).toBeUndefined();
    expect(locateTask('x', {}, none)).toBeUndefined();
    expect(locateTask({ cwd }, {}, () => { throw new Error('x'); })).toBeUndefined();
  });
});
