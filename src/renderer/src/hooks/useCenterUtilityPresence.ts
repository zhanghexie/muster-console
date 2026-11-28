import { useEffect } from 'react';
import { usePresence } from '../components/motion';
import type { UtilitySelection } from '../panels/LeftPanel';

/** Retain a utility through exit and while externally hosted, notifying its owner on transitions. */
export function useCenterUtilityPresence(
  selection: UtilitySelection, open: boolean, retained: boolean,
  onShow: (selection: UtilitySelection) => void, onGone: (selection: UtilitySelection) => void
) {
  const presence = usePresence(open);
  useEffect(() => { if (open) onShow(selection); }, [open, selection, onShow]);
  useEffect(() => { if (!presence.mounted && !retained) onGone(selection); }, [presence.mounted, retained, selection, onGone]);
  return presence;
}
