import { useGitCommitDetails } from '../hooks/useGitCommitDetails';
import { useGitHistoryResource } from '../hooks/useGitHistoryResource';
import { useGitHistoryViewport } from '../hooks/useGitHistoryViewport';
import { useScopedState } from '../hooks/useScopedState';
import { useDomEvent } from '../hooks/useDomEvent';
import { ErrorTip } from '../components/ErrorTip';
import { BrandLoading } from '../components/BrandLoader';
import { useGitWorkspaceScope, useScopedGit } from './gitpanel/GitWorkspaceScope';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getResolvedLocale } from '../../../shared/i18n';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { SplitPane } from '../components/SplitPane';
import { useListKeyboardNav } from '../hooks/useListKeyboardNav';
import { FileDiffView } from './FileDiffView';
import { GitChangeTree } from './GitChangeTree';
import {
  type GraphLink,
  type GraphRow
} from './gitGraphLayout';

const noopPaths = (_paths: string[]): void => {};

const PAGE = 80;
const ROW_H = 30;
const LANE_W = 14;
const DOT_R = 3.5;
const PAD_L = 12;
const GRAPH_PAD_R = 10;
/** 文案与该行最右图线之间的间距 */
const TEXT_GAP = 8;
/** 虚拟滚动：可视区上下各多渲染的行数，避免快速滚动出现空白 */
const VIRTUAL_OVERSCAN = 8;

/** 该行涉及的最右泳道（节点 + 上下连线） */
function rowOuterCol(row: GraphRow): number {
  let max = row.col;
  for (const l of row.topLinks) max = Math.max(max, l.from, l.to);
  for (const l of row.bottomLinks) max = Math.max(max, l.from, l.to);
  return max;
}

function rowTextLeft(row: GraphRow): number {
  return PAD_L + rowOuterCol(row) * LANE_W + DOT_R + TEXT_GAP;
}

function formatDate(d: string): string {
  try {
    // 跟随应用界面语言（原来硬编码 zh-CN）
    return new Date(d).toLocaleString(getResolvedLocale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return d;
  }
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function branchLabel(name: string): string {
  return name.replace(/^remotes\//, '');
}

function linkPath(
  fromCol: number,
  toCol: number,
  y0: number,
  y1: number
): string {
  const x0 = PAD_L + fromCol * LANE_W;
  const x1 = PAD_L + toCol * LANE_W;
  if (fromCol === toCol) {
    return `M ${x0} ${y0} L ${x1} ${y1}`;
  }
  const mid = (y0 + y1) / 2;
  return `M ${x0} ${y0} C ${x0} ${mid}, ${x1} ${mid}, ${x1} ${y1}`;
}

function GraphSvg({
  rows,
  columns,
  startIdx,
  endIdx
}: {
  rows: GraphRow[];
  columns: number;
  /** 可见行 [startIdx, endIdx) 半开区间，虚拟滚动时只渲染窗口内 SVG 元素 */
  startIdx: number;
  endIdx: number;
}): React.JSX.Element {
  const width = PAD_L + Math.max(columns, 1) * LANE_W + GRAPH_PAD_R;
  const totalH = Math.max(rows.length * ROW_H, ROW_H);
  const parts: React.ReactNode[] = [];

  const lo = Math.max(0, startIdx);
  const hi = Math.min(rows.length, endIdx);

  const drawLinks = (links: GraphLink[], y0: number, y1: number, keyPrefix: string) => {
    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      parts.push(
        <path
          key={`${keyPrefix}-${i}-${link.from}-${link.to}`}
          d={linkPath(link.from, link.to, y0, y1)}
          stroke={link.color}
          strokeWidth={1.6}
          fill="none"
        />
      );
    }
  };

  for (let y = lo; y < hi; y++) {
    const row = rows[y];
    const yTop = y * ROW_H;
    const yMid = yTop + ROW_H / 2;
    const yBot = yTop + ROW_H;
    drawLinks(row.topLinks, yTop, yMid, `t${y}`);
    drawLinks(row.bottomLinks, yMid, yBot, `b${y}`);
    const cx = PAD_L + row.col * LANE_W;
    parts.push(
      <circle
        key={`d${y}`}
        cx={cx}
        cy={yMid}
        r={DOT_R}
        fill={row.color}
        stroke="var(--canvas)"
        strokeWidth={1.5}
      />
    );
  }

  return (
    <svg className="git-hist-svg" width={width} height={totalH}>
      {parts}
    </svg>
  );
}

/** HEAD | --all | 本地分支名 */
type HistScope = string;

export function GitHistory({
  repoPath,
  currentBranch,
  active
}: {
  repoPath: string;
  currentBranch?: string;
  active: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const git = useScopedGit();
  const { workspaceId, rootsRevision } = useGitWorkspaceScope();
  const [selected, setSelected] = useState<string | null>(null);
  const scopeIdentity = [workspaceId, rootsRevision, repoPath];
  const [scope, setScope] = useScopedState<HistScope>(scopeIdentity, 'HEAD');
  const [localBranches, setLocalBranches] = useScopedState<string[]>(scopeIdentity, []);
  const [scopeOpen, setScopeOpen] = useScopedState([...scopeIdentity, active], false);
  const [scopeQuery, setScopeQuery] = useScopedState([...scopeIdentity, active], '');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scopeMenuRef = useRef<HTMLDivElement | null>(null);
  const historyKey = JSON.stringify([workspaceId, rootsRevision, repoPath, scope]);
  const clearDetailRef = useRef<() => void>(() => {});
  const resetSelection = useCallback(() => { setSelected(null); clearDetailRef.current(); }, []);
  const { commits, branchHeads, hasMore, loading, error, graphRows, graphColumns, historyReady, loadMore } =
    useGitHistoryResource({ git, active, historyKey, repoPath, scope, selected, setLocalBranches, resetSelection });
  const { files, filesError, filesLoading, selectedFile, setSelectedFile, diffText, diffError, diffLoading, clearDetail } =
    useGitCommitDetails({ git, active, historyReady, workspaceId, rootsRevision,
      repoPath, selected, unavailable: t('Git API 未就绪，请重启应用') });
  clearDetailRef.current = clearDetail;
  const { visibleStart, visibleEnd, updateVisibleRange } = useGitHistoryViewport(scrollRef, commits.length, ROW_H, VIRTUAL_OVERSCAN, PAGE);

  useDomEvent((!scopeOpen) ? null : document, 'pointerdown', (e: PointerEvent) => {
      if (!scopeMenuRef.current?.contains(e.target as Node)) setScopeOpen(false);
    }, true);

  const filteredLocals = useMemo(() => {
    const q = scopeQuery.trim().toLowerCase();
    if (!q) return localBranches;
    return localBranches.filter((n) => n.toLowerCase().includes(q));
  }, [localBranches, scopeQuery]);

  const pickScope = (v: HistScope) => {
    setScope(v);
    setScopeOpen(false);
    setScopeQuery('');
  };

  const onSelectCommit = (sha: string) => {
    if (selected === sha) {
      setSelected(null);
      clearDetail();
      return;
    }
    setSelected(sha);
  };

  const commitNavIds = useMemo(() => commits.map((c) => c.sha), [commits]);
  const { onListKeyDown: onCommitListKeyDown, getItemProps: getCommitItemProps } =
    useListKeyboardNav({
      items: commitNavIds,
      selectedId: selected,
      // Keyboard must not toggle-deselect when Arrow stays on same row (boundary).
      onSelect: setSelected
    });

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateVisibleRange(el);
    if (hasMore && el.scrollTop + el.clientHeight >= el.scrollHeight - 120) loadMore();
  }, [hasMore, loadMore]);

  const graphWidth = PAD_L + Math.max(graphColumns, 1) * LANE_W + GRAPH_PAD_R;

  const headsBySha = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const b of branchHeads) {
      const list = m.get(b.commit.sha) ?? [];
      list.push(b.name);
      m.set(b.commit.sha, list);
    }
    return m;
  }, [branchHeads]);

  const selectedCommit = useMemo(
    () => (selected ? commits.find((c) => c.sha === selected) ?? null : null),
    [commits, selected]
  );
  const selectedMsg = selectedCommit?.commit.message.split('\n')[0] || '';

  if (!active && !historyReady) return <div className="git-history-pane" />;

  const scopeLabel =
    scope === 'HEAD'
      ? currentBranch
        ? t('当前（{{branch}}）', { branch: currentBranch })
        : t('当前分支')
      : scope === '--all'
        ? t('所有分支')
        : scope;

  const commitList = (
    <div className="git-hist-list-wrap">
      {loading && commits.length === 0 ? (
        <div className="empty-hint"><BrandLoading>{t('加载提交历史…')}</BrandLoading></div>
      ) : commits.length === 0 ? (
        error ? null : <div className="empty-hint">{t('暂无提交')}</div>
      ) : (
        <div
          ref={scrollRef}
          className="git-history-scroll"
          tabIndex={0}
          onScroll={onScroll}
          onKeyDown={onCommitListKeyDown}
        >
          <div className="git-hist-body" style={{ minHeight: commits.length * ROW_H }}>
            <div
              className="git-hist-graph"
              style={{ width: graphWidth, height: commits.length * ROW_H }}
            >
              <GraphSvg
                rows={graphRows}
                columns={graphColumns}
                startIdx={visibleStart}
                endIdx={visibleEnd}
              />
            </div>
            <div className="git-hist-rows">
              {/* 虚拟滚动：上下用空 div 占位，只渲染可见窗口内的行，避免改 CSS 定位 */}
              <div style={{ height: visibleStart * ROW_H }} aria-hidden />
              {commits.slice(visibleStart, visibleEnd).map((c, i) => {
                const y = visibleStart + i;
                const row = graphRows[y];
                const msg = c.commit.message.split('\n')[0] || '';
                const author = c.commit.author.name;
                const date = formatDate(c.commit.author.date);
                const sha = shortSha(c.sha);
                const textLeft = row ? rowTextLeft(row) : graphWidth;
                const branches = (headsBySha.get(c.sha) ?? [])
                  .slice()
                  .sort((a, b) => {
                    const score = (n: string) => {
                      if (
                        currentBranch &&
                        (n === currentBranch || n.endsWith('/' + currentBranch))
                      )
                        return 0;
                      if (n.startsWith('remotes/')) return 2;
                      return 1;
                    };
                    return score(a) - score(b) || a.localeCompare(b);
                  });
                const isSel = selected === c.sha;

                return (
                  <button
                    key={c.sha}
                    type="button"
                    {...getCommitItemProps(c.sha)}
                    className={`git-hist-row${isSel ? ' is-selected' : ''}`}
                    style={{ height: ROW_H, paddingLeft: textLeft }}
                    onClick={() => onSelectCommit(c.sha)}
                  >
                    <span className="git-hist-main">
                      {branches.slice(0, 3).map((name) => {
                        const cur =
                          !!currentBranch &&
                          (name === currentBranch || name.endsWith('/' + currentBranch));
                        return (
                          <span
                            key={name}
                            className={`git-hist-branch${cur ? ' is-current' : ''}`}
                            style={{
                              borderColor: row?.color ?? 'var(--fg-muted)',
                              color: cur ? 'var(--status-info-fg)' : 'var(--fg-secondary)'
                            }}
                            title={name}
                          >
                            {branchLabel(name)}
                          </span>
                        );
                      })}
                      {branches.length > 3 ? (
                        <span className="git-hist-branch-more">+{branches.length - 3}</span>
                      ) : null}
                      <span className="git-hist-msg" title={msg}>
                        {msg}
                      </span>
                    </span>
                    <span className="git-hist-meta">
                      <span className="git-hist-author" title={author}>
                        {author}
                      </span>
                      <span className="git-hist-sha">{sha}</span>
                      <span className="git-hist-date">{date}</span>
                    </span>
                  </button>
                );
              })}
              <div style={{ height: Math.max(0, (commits.length - visibleEnd) * ROW_H) }} aria-hidden />
            </div>
          </div>
          {hasMore ? <div className="git-hist-more">{t('滚动加载更多…')}</div> : null}
        </div>
      )}
    </div>
  );

  const commitDetail = selected ? (
    <div className="git-hist-detail">
      <div className="git-hist-detail-head">
        <span className="git-hist-sha">{shortSha(selected)}</span>
        <span className="git-hist-msg" title={selectedMsg}>
          {selectedMsg}
        </span>
      </div>
      <SplitPane
        axis="row"
        className="git-hist-detail-body"
        defaultPrimaryRatio={0.38}
        minPrimary={120}
        minSecondary={160}
        reverse
        aria-label={t('拖动调整文件列表与 Diff 宽度')}
      >
        <div className="git-hist-files">
          {filesLoading ? (
            <div className="empty-hint"><BrandLoading>{t('加载变更…')}</BrandLoading></div>
          ) : filesError ? (
            <ErrorTip active={active} message={filesError} />
          ) : (
            <GitChangeTree
              files={files}
              zone="staged"
              selectedFile={selectedFile}
              activeZone
              busy={false}
              readOnly
              badgeOf={(f) => f.index.trim() || 'M'}
              onSelectFile={(f) => setSelectedFile(f.path)}
              onTogglePaths={noopPaths}
              repoPath={repoPath}
            />
          )}
        </div>
        <div className="git-hist-diff">
          {diffError ? (
            <ErrorTip active={active} message={diffError} />
          ) : (
            <div className="git-diff-scroll">
              <ErrorBoundary label="Commit Diff">
                <FileDiffView diffText={diffText} loading={diffLoading} />
              </ErrorBoundary>
            </div>
          )}
        </div>
      </SplitPane>
    </div>
  ) : null;

  return (
    <div className={`git-history-pane${selected ? ' has-detail' : ''}`} {...(!active ? { inert: '', 'aria-hidden': true } : {})}>
      <div className="git-hist-toolbar">
        <span className="git-hist-scope-label">{t('范围')}</span>
        <div className="git-hist-scope-wrap" ref={scopeMenuRef}>
          <button
            type="button"
            className={`git-hist-scope-btn${scopeOpen ? ' is-open' : ''}`}
            title={scopeLabel}
            onClick={() => setScopeOpen((v) => !v)}
          >
            <span className="git-hist-scope-text">{scopeLabel}</span>
            <span className="git-branch-caret" aria-hidden>
              ▾
            </span>
          </button>
          {scopeOpen && active ? (
            <div className="git-hist-scope-menu">
              <button
                type="button"
                className={`git-hist-scope-option${scope === 'HEAD' ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickScope('HEAD')}
              >
                {currentBranch ? t('当前（{{branch}}）', { branch: currentBranch }) : t('当前分支')}
              </button>
              <button
                type="button"
                className={`git-hist-scope-option${scope === '--all' ? ' is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickScope('--all')}
              >
                {t('所有分支')}
              </button>
              <div className="git-hist-scope-group">{t('本地分支')}</div>
              <input
                className="git-hist-scope-search"
                type="search"
                placeholder={t('搜索本地分支…')}
                value={scopeQuery}
                autoFocus
                onChange={(e) => setScopeQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setScopeOpen(false);
                }}
              />
              <div className="git-hist-scope-list">
                {filteredLocals.length === 0 ? (
                  <div className="git-hist-scope-empty">{t('无匹配')}</div>
                ) : (
                  filteredLocals.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={`git-hist-scope-option${scope === name ? ' is-active' : ''}`}
                      title={name}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickScope(name)}
                    >
                      <span className="git-hist-scope-option-name">{name}</span>
                      {name === currentBranch ? (
                        <span className="git-hist-scope-badge">{t('当前')}</span>
                      ) : null}
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {error ? <ErrorTip active={active} message={error} /> : null}
      {selected && commitDetail ? (
        <SplitPane
          axis="column"
          className="git-hist-split-body"
          defaultPrimaryRatio={0.55}
          minPrimary={100}
          minSecondary={120}
          aria-label={t('拖动调整历史与变更高度')}
        >
          {commitList}
          {commitDetail}
        </SplitPane>
      ) : (
        <div className="git-hist-split-body">{commitList}</div>
      )}
    </div>
  );
}
