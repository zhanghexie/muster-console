import { describe, expect, it } from 'vitest';
import { parseWorkflowDefinitionSelection, parseWorkflowRunSelection, workflowDefinitionSelection, workflowRunOwner, workflowRunSelection } from '../../src/renderer/src/workflowRunNavigation';
import { supportsCenterSplitRef } from '../../src/renderer/src/centerSplitSupport';
import { canCloseCenterPane } from '../../src/renderer/src/hooks/useCenterPaneDrag';
import { getCenterSplitState } from '../../src/renderer/src/centerSplitStore';

describe('工作流运行路由', () => {
  it('将工作区与运行身份一起编码，历史不跟随当前工作区', () => {
    const sel = workflowRunSelection('ws/a', 'run:1/2');
    expect(parseWorkflowRunSelection(sel)).toEqual({ workspaceId: 'ws/a', runId: 'run:1/2' });
    expect(workflowRunSelection('other', 'run:1/2')).not.toBe(sel);
    expect(supportsCenterSplitRef({ kind: 'utility', sel }, { sessions: [], navigation: [] })).toBe(true);
    expect(canCloseCenterPane({ kind: 'utility', sel }, { ...getCenterSplitState(), open: false }, 0)).toBe(true);
  });
  it('拒绝失真和缺少归属的引用', () => {
    for (const sel of ['workflow-run:r1', 'workflow-run:/r1', 'workflow-run:w/', 'workflow-run:%ZZ/r1', 'workflow-run:w/r/x']) {
      expect(parseWorkflowRunSelection(sel)).toBeNull();
      expect(supportsCenterSplitRef({ kind: 'utility', sel }, { sessions: [], navigation: [] })).toBe(false);
    }
  });
  it('旧人工编辑器入口无法回放到分屏', () => {
    const sel = 'workflow-editor:ws%2Fone/review-flow';
    expect(supportsCenterSplitRef({ kind: 'utility', sel }, { sessions: [], navigation: [] })).toBe(false);
  });
  it('定义与运行分别保留工作区和历史身份', () => {
    const definition = workflowDefinitionSelection('ws/one', 'review-flow');
    expect(parseWorkflowDefinitionSelection(definition)).toEqual({ workspaceId: 'ws/one', workflowId: 'review-flow' });
    expect(workflowRunOwner(definition)).toBe('ws/one');
    expect(parseWorkflowRunSelection(definition)).toBeNull();
    expect(supportsCenterSplitRef({ kind: 'utility', sel: definition }, { sessions: [], navigation: [] })).toBe(true);
    expect(parseWorkflowDefinitionSelection('workflow-definition:ws/%XX')).toBeNull();
  });
});
