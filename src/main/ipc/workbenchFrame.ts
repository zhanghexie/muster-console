import type { IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppContext } from '../context';

/** Sender identity and the committed URL both matter when authorizing sensitive desktop actions. */
export function isWorkbenchFrame(ctx: AppContext, event: IpcMainInvokeEvent): boolean {
  const contents = ctx.getWindow()?.webContents;
  const frame = event?.senderFrame;
  if (!contents || !frame || frame !== contents.mainFrame || event.sender !== contents) return false;
  const expected = URL.parse(process.env.ELECTRON_RENDERER_URL || pathToFileURL(path.resolve(__dirname, '../renderer/index.html')).href);
  const actual = URL.parse(frame.url);
  if (!actual || !expected) return false;
  expected.hash = ''; expected.search = '';
  actual.hash = ''; actual.search = '';
  return actual.href === expected.href;
}
