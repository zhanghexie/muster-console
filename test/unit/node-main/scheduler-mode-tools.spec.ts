import { expect, it, vi } from 'vitest';
import { createModeExtensionFactory, ModeController, type ModeToolBinding } from '../../../src/main/agent/providers/modeExtension';

function prepareTools(controller: ModeController) {
  let binding!: ModeToolBinding;
  const handlers = new Map<string, (event: never) => unknown>();
  const getActiveTools = vi.fn(() => ['read', 'bash']);
  createModeExtensionFactory(controller, 'scheduler', tools => { binding = tools; })({
    on: (event, handler) => { handlers.set(event, handler); },
    getActiveTools,
    setActiveTools: vi.fn()
  });
  return { binding, handlers, getActiveTools };
}

it('变更模式和清理计划在 Pi 连接准备及退休后不调用扩展 API', () => {
  const controller = new ModeController();
  const { binding, getActiveTools } = prepareTools(controller);
  controller.setMode('ask');
  expect(getActiveTools).not.toHaveBeenCalled();

  binding.attach();
  controller.setMode('plan');
  expect(getActiveTools).toHaveBeenCalledTimes(1);
  controller.executing = true;
  controller.planSteps = [{ step: 1, text: '检查', completed: false }];

  binding.detach();
  getActiveTools.mockImplementation(() => { throw new Error('old extension context'); });
  expect(() => controller.abandonPlan()).not.toThrow();
  expect(controller.executing).toBe(false);
  expect(controller.planSteps).toEqual([]);
  controller.setMode('default');
  expect(getActiveTools).toHaveBeenCalledTimes(1);
});

it('旧扩展的退场回调不能解绑已经接管的 Pi 连接', () => {
  const controller = new ModeController();
  const previous = prepareTools(controller);
  previous.binding.attach();
  const replacement = prepareTools(controller);
  replacement.binding.attach();

  previous.binding.detach();
  previous.handlers.get('session_shutdown')!(undefined as never);
  controller.setMode('ask');
  expect(replacement.getActiveTools).toHaveBeenCalledTimes(1);
  expect(previous.getActiveTools).not.toHaveBeenCalled();
});
