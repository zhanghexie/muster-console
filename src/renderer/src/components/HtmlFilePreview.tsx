import React, { useMemo } from 'react';
import { useHtmlPreviewLease } from '../hooks/useHtmlPreviewLease';
import type { WorkspaceFileRef } from '../../../shared/types';
import { buildWorkspaceResourceUrl } from '../../../shared/mediaKinds';
import { injectPanelRelay } from '../../../shared/panelRelay';
import { isWebGateway } from '../webGatewayEnvironment';

export function htmlWithResourceBase(content: string, baseUrl?: string): string {
  if (!baseUrl) return injectPanelRelay(content);
  const document = new DOMParser().parseFromString(content, 'text/html');
  const base = document.querySelector('base[href]') ?? document.createElement('base');
  base.setAttribute('href', new URL(base.getAttribute('href') || '.', baseUrl).href);
  document.head.prepend(base);
  return injectPanelRelay(`<!doctype html>${document.documentElement.outerHTML}`);
}

/** 桌面允许脚本，手机显式禁用；不放开同源，Web 仅传源根只读预览能力。 */
export function HtmlFilePreview({ content, fileRef, rootsRevision, label, allowScripts = true, className = 'file-editor-preview file-editor-preview-html' }: {
  content: string; fileRef?: WorkspaceFileRef; rootsRevision: number; label: string; allowScripts?: boolean; className?: string;
}): React.JSX.Element {
  const { scope, webBase } = useHtmlPreviewLease(fileRef, rootsRevision);
  const base = isWebGateway() ? webBase?.scope === scope ? webBase.url : undefined : fileRef ? buildWorkspaceResourceUrl(fileRef) : undefined;
  const html = useMemo(() => htmlWithResourceBase(content, base), [content, base]);
  if (isWebGateway() && fileRef && !base) return <div role="status">{webBase?.scope === scope ? webBase.error : label}</div>;
  return <iframe className={className} aria-label={label} sandbox={allowScripts ? 'allow-scripts' : ''} srcDoc={html} />;
}
