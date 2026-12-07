import type { Input } from 'electron';
import { eventToChord, resolveBinding, serializeChord, type KeybindingOverrides } from '../shared/keybindings';

/** Compare the same configured chord in renderer-owned frames and native browser guests. */
export function matchesPanelCloseShortcut(input: Input, overrides?: KeybindingOverrides): boolean {
  if (input.type !== 'keyDown' || input.isComposing) return false;
  const chord = eventToChord({ key: input.key, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta });
  return !!chord && serializeChord(chord) === resolveBinding('panel.close', overrides);
}
