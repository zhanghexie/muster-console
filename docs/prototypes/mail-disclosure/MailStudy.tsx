import React, { useRef, useState } from 'react';
import { AnimatedDetails } from '../../../src/renderer/src/components/AnimatedDetails';
import { IconChevronDown, IconChevronLeft, IconChevronRight } from '../../../src/renderer/src/components/icons';
import { useScrollEdges } from '../../../src/renderer/src/hooks/useScrollEdges';
import scout from '../../../src/renderer/src/assets/subagents/scout.webp';
import rivet from '../../../src/renderer/src/assets/subagents/rivet.webp';
import './mail-study.css';

// One fictional exchange, in transcript order. Nothing is sent to a mailbox.
const tester = { name: '星探 · 导出复现', avatar: scout };
const engineer = { name: '铆钉 · 代码核查', avatar: rivet };
export const letters = [
  {
    id: 'request', sent: true, peer: tester, subject: '对照筛选结果和导出的行数',
    body: <>
      <p>请用同一份订单数据，分别在第一页和第二页导出 CSV，核对两份文件里的订单号。</p>
      <p>再把每页条数改成 50，保留原来的筛选条件，看看导出的行数会不会跟着变。</p>
    </>
  },
  {
    id: 'report', sent: false, peer: tester, subject: '导出的行数跟着每页条数变化',
    body: <>
      <p>筛选后共命中 <strong>137 条</strong>订单。我做了三次导出，统计时都扣除了表头。</p>
      <ol>
        <li>第一页导出 20 条，对应第 1 到 20 条记录。</li>
        <li>切到第二页再导出，还是 20 条，但订单号变成了第 21 到 40 条。</li>
        <li>改成每页 50 条，回到第一页导出，文件里有 50 条。</li>
      </ol>
      <p>另外试了一次末页。按每页 20 条分页，最后一页只剩 17 条，导出来也是 17 条。几次操作期间，页面上的筛选总数始终是 137。</p>
      <p><strong>复现结论</strong>　文件只包含当前页的记录。修复后可以从第二页导出，对照首尾两笔订单，确认跨页记录没有遗漏或重复。</p>
    </>
  },
  {
    id: 'diagnosis', sent: false, peer: engineer, subject: '导出按钮取了当前页的数据',
    body: <>
      <p>导出按钮把表格当前显示的行直接传给了 CSV 生成器。生成器收到的已经是分页后的结果。</p>
      <p>建议给导出单独传入筛选和排序条件，按批次取齐匹配记录。界面继续保持原页码，用户看表的位置也能保留。</p>
    </>
  }
];

type Letter = typeof letters[number];
export type MailView = 'single' | 'group' | 'original';
export type MailState = { open: string[]; current: number };
export const initialMailState: MailState = { open: [], current: letters.length - 1 };

function Identity({ letter }: { letter: Letter }) {
  return letter.sent ? (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="1" /><path d="m3 6 9 7 9-7" />
    </svg>
  ) : <img src={letter.peer.avatar} width="16" height="16" alt="" draggable={false} />;
}

function Route({ letter }: { letter: Letter }) {
  return <>
    <Identity letter={letter} />
    {letter.sent && <span>已发给</span>}
    <span className="ms-peer">{letter.peer.name}</span>
    {!letter.sent && <span>来信</span>}
  </>;
}

function LetterBody({ letter }: { letter: Letter }) {
  const edges = useScrollEdges();
  return <div className="ms-body" ref={edges}>{letter.body}</div>;
}

function Envelope({ grouped, index, expanded, toggle, select }: {
  grouped: boolean; index: number; expanded: boolean;
  toggle: (next: boolean) => void; select: (index: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const letter = letters[index];
  return <div className="ms-envelope" onKeyDown={event => {
    if (event.key !== 'Escape' || !expanded) return;
    event.stopPropagation();
    host.current?.querySelector('summary')?.focus();
    toggle(false);
  }} ref={host}>
    <AnimatedDetails className="ms-disclosure" open={expanded} onToggle={toggle} summary={<>
      {grouped ? <>
        <span className="ms-portraits"><Identity letter={letters[1]} /><Identity letter={letters[2]} /></span>
        <span>与星探、铆钉往来 {letters.length} 封信</span>
      </> : <Route letter={letter} />}
      <IconChevronDown size={14} className="ms-chevron" />
    </>}>
      <div className="ms-paper" {...(!expanded && { inert: '' })}>
        {grouped && <div className="ms-pages">
          <button type="button" aria-label="上一封" aria-disabled={index === 0}
            onClick={() => index > 0 && select(index - 1)}><IconChevronLeft /></button>
          <span>{index + 1} / {letters.length}</span>
          <button type="button" aria-label="下一封" aria-disabled={index === letters.length - 1}
            onClick={() => index < letters.length - 1 && select(index + 1)}><IconChevronRight /></button>
        </div>}
        <header aria-live="polite">
          {grouped && <div className="ms-route"><Route letter={letter} /></div>}
          <h3>{letter.subject}</h3>
        </header>
        <LetterBody key={letter.id} letter={letter} />
      </div>
    </AnimatedDetails>
  </div>;
}

/** Compare views without changing the timeline or the assistant's answer. */
export function MailStudy({ view, state, onChange }: {
  view: MailView; state?: MailState; onChange?: (next: MailState) => void;
}) {
  const [local, setLocal] = useState(initialMailState);
  const { open, current } = state ?? local;
  const change = onChange ?? setLocal;
  const grouped = view === 'group';
  return <div className="ms-chat" data-view={view}>
    <div className="ms-question">为什么筛选出 137 条订单，导出的 CSV 里却只有 20 条？</div>
    <p>我请星探复现了导出过程，铆钉也核对了代码。</p>
    <div className="ms-letters">
      {view === 'original' ? letters.map(letter => <article className="ms-paper" key={letter.id}>
        <header className="ms-route"><Identity letter={letter} />
          <span>{letter.sent ? '已发送 · 收件人 ' + letter.peer.name : letter.peer.name + ' · 来信'} · {letter.subject}</span>
        </header>
        <div className="ms-body">{letter.body}</div>
      </article>) : (grouped ? ['thread'] : letters.map(letter => letter.id)).map((id, i) =>
        <Envelope key={id} grouped={grouped} index={grouped ? current : i} expanded={open.includes(id)}
          toggle={next => change({ current, open: next ? [...open, id] : open.filter(item => item !== id) })}
          select={index => change({ current: index, open })} />
      )}
    </div>
    <p className="ms-answer">导出只取了<strong>当前页的 20 条订单</strong>，其余 117 条还在。</p>
  </div>;
}
