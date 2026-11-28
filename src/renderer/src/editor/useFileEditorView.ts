import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language';
import { getResolvedAppearance, subscribeAppearance } from '../theme';
import { workbenchAppearanceTheme, workbenchEditorTheme, workbenchSyntaxHighlighting } from './workbenchCmTheme';

/** Own the persistent CodeMirror view and its live appearance subscription. */
export function useFileEditorView(
  hostRef: RefObject<HTMLDivElement>,
  viewRef: MutableRefObject<EditorView | null>,
  fileExtensions: Extension[],
  onDocumentChange: () => void,
  detachedDocument: MutableRefObject<string | null>
): boolean {
  const [extensions] = useState(() => fileExtensions);
  const [ready, setReady] = useState(false);
  const currentChange = useRef(onDocumentChange);
  useLayoutEffect(() => { currentChange.current = onDocumentChange; }, [onDocumentChange]);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const appearanceCompartment = new Compartment();
    const initialAppearance = getResolvedAppearance();
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          history(),
          foldGutter(),
          indentOnInput(),
          bracketMatching(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap]),
          appearanceCompartment.of(workbenchAppearanceTheme(initialAppearance)),
          workbenchEditorTheme,
          workbenchSyntaxHighlighting,
          ...extensions,
          EditorView.updateListener.of(update => { if (update.docChanged) currentChange.current(); })
        ]
      }),
      parent: host
    });
    detachedDocument.current = null;
    viewRef.current = view;
    view.dom.dataset.appearanceRevision = String(initialAppearance.revision);
    const stopAppearance = subscribeAppearance(appearance => {
      view.dispatch({ effects: appearanceCompartment.reconfigure(workbenchAppearanceTheme(appearance)) });
      view.dom.dataset.appearanceRevision = String(appearance.revision);
    });
    setReady(true);
    return () => {
      stopAppearance();
      detachedDocument.current = view.state.doc.toString();
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
      setReady(false);
    };
  }, [extensions, hostRef, viewRef, detachedDocument]);
  return ready;
}
