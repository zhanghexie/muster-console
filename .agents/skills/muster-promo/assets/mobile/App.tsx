import React, { useState, use, Suspense } from 'react';
import { Linking } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { MobileRoot as Root } from './src/ui/MobileRoot';

function data(en, open) {
  const t = (zh, english) => (en ? english : zh);
  const date = new Date();
  const at = (h, m) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m).getTime();
  const list = [
    [
      'stage',
      'music',
      t('音乐节排期', 'Festival schedule'),
      t('主舞台和林间舞台重叠了 15 分钟。', 'Two sets overlap by 15 minutes.'),
      9,
      40,
    ],
    [
      'map',
      'maps',
      t('场地导览', 'Venue guide'),
      t('已标出东门到主舞台的无障碍路线。', 'Step-free routes are on the map.'),
      9,
      32,
    ],

    [
      'tickets',
      'development',
      t('票务服务', 'Ticketing API'),
      t('正在测试断网时的验票流程。', 'Testing offline ticket scans.'),
      9,
      18,
    ],
  ];
  const rows = list.map(([id, icon, name, preview, h, m], i) => ({
    target: { kind: 'agent', id },
    title: name,
    workspaceName: name,
    workspaceId: id,
    icon: 'builtin-workspace:' + icon,
    preview,
    updatedAt: at(h, m),
    phase: i === 0 || i === 2 ? 'working' : 'done',
  }));
  function worker(id, i, title, phase, preview, h, m) {
    return { ...rows[i], title, phase, preview, updatedAt: at(h, m), target: { kind: 'worker', id } };
  }
  const task = worker(
    'star',
    0,
    t('Codex · 收藏演出', 'Codex · Favorites'),
    'needs_you',
    t('两场演出时间重叠，能同时收藏吗？', 'Can fans save both overlapping sets?'),
    9,
    40
  );
  const tests = worker(
    'tests',
    0,
    t('Claude Code · 冲突测试', 'Claude Code · Conflict tests'),
    'working',
    t('正在检查跨过午夜的演出。', 'Checking sets that cross midnight.'),
    9,
    38
  );
  const path = worker(
    'route',
    1,
    t('入口步行时间', 'Walking times'),
    'working',
    t('正在计算从东门到三个舞台的步行时间。', 'Timing each route from the east gate.'),
    9,
    35
  );
  const ramp = worker(
    'access',
    1,
    t('无障碍入口', 'Accessible entry'),
    'needs_you',
    t('请确认东门的无障碍路线。', 'Confirm the step-free route from East Gate.'),
    9,
    33
  );
  const check = worker(
    'check',
    2,
    t('检票回归', 'Check-in tests'),
    'done',
    t('48 条用例全部通过。', 'All 48 checks pass.'),
    9,
    29
  );
  const twice = worker(
    'scan',
    2,
    t('重复扫码', 'Repeat scans'),
    'done',
    t('重复扫码只记一次。', 'One check-in per ticket.'),
    9,
    22
  );
  const devices = [
    {
      id: 'desk',
      name: t('工作室', 'Studio'),
      platform: 'darwin',
      state: 'online',
      agents: rows,
      conversations: [task, tests, path, ramp, check, twice],
    },
  ];
  const recent = [...rows, task, tests, ramp, path, check, twice].map((r) => ({
    hostId: 'desk',
    ...r.target,
  }));
  const messages = [
    {
      id: 'm1',
      role: 'user',
      text: t('帮我检查一下收藏演出时的时间冲突。', 'Check for conflicts in my saved sets.'),
      createdAt: at(9, 36),
    },
    {
      id: 'm2',
      role: 'assistant',
      createdAt: at(9, 39),
      text: t(
        '首尾相接的演出没有冲突。\n\n**主舞台和林间舞台重叠了 15 分钟。**\n\n| 舞台 | 演出时间 |\n| --- | --- |\n| 主舞台 | 15:00 – 16:00 |\n| 林间舞台 | 15:45 – 16:30 |',
        'Back-to-back sets are fine.\n\n**These two sets overlap by 15 minutes.**\n\n| Stage | Set time |\n| --- | --- |\n| Main | 15:00 – 16:00 |\n| Forest | 15:45 – 16:30 |'
      ),
    },
    {
      id: 'm3',
      role: 'assistant',
      text: '',
      createdAt: at(9, 40),
      question: {
        id: 'overlap',
        status: 'pending',
        text: t('两场演出时间重叠时，可以同时收藏吗？', 'Can fans save both sets if they overlap?'),
        options: [
          { label: t('保留两场，提示重叠时长', 'Keep both. Show minutes of overlap.'), value: 'both' },
        ],
      },
    },
  ];
  const noop = () => {};
  const thread = {
    ref: { hostId: 'desk', ...task.target },
    hostName: devices[0].name,
    loading: false,
    data: { ...task, type: 'thread', canSend: true, messages },
  };
  return {
    ready: true,
    refreshing: false,
    devices,
    recent,
    pinnedRecent: [recent[0]],
    unreadRecent: [recent[1], recent[3]],
    refresh: noop,
    pair: noop,
    removeHost: noop,
    removeRecent: noop,
    setRecentPinned: noop,
    retryHost: noop,
    openThread: async () => open(thread),
    closeThread: () => open(undefined),
    loadOlder: noop,
    send: noop,
    approve: noop,
    answer: noop,
    draftText: noop,
    rememberDraftText: noop,
  };
}
function Demo({ en }) {
  const [thread, open] = useState();
  const [model] = useState(() => data(en, open));

  return <Root model={{ ...model, thread }} />;
}
// Used only in a disposable Expo project. Start a fresh process per language.
const locale = Linking.getInitialURL().then(async (url) => {
  if (!url || !/^muster-mobile:\/\/preview\/(zh|en)$/.test(url))
    throw Error('Launch with the promo preview link');
  const en = url.endsWith('/en');
  await SecureStore.setItemAsync('muster.mobile.language.v1', en ? 'en' : 'zh-CN');
  return en;
});
function Preview() {
  return <Demo en={use(locale)} />;
}
export default function Entry() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
