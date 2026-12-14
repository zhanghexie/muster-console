// Only used by the isolated demo. Feed the same example through the app's
// workflow navigation, execution graph and run history views.
module.exports = ({ id, flowName, nodes, edges, roles, t, nav, details }) => {
  const runId = 'festival-0816',
    startedAt = Date.now() - 86000,
    updatedAt = startedAt + 81000;
  const notes = [
    t('演出时间与舞台已核对。', 'Stage names and set times verified.'),
    t(
      '三组用例通过。首尾相接不提醒，实际重叠 15 分钟。',
      'All three cases pass. Adjacent sets need no warning. Overlapping sets share 15 minutes.'
    ),
    t(
      '窄屏验收通过，收藏按钮与时间均可见。',
      'On a narrow screen both the stars and set times remain visible.'
    ),
    t('排期与收藏检查通过，可以提交发布确认。', 'Schedule and favorites checks passed. Ready for review.'),
  ];
  const question = nodes.at(-1).question;
  const definition = {
    id,
    name: flowName,
    version: 'graph.v1',
    architecture: 'graph',
    nodes: nodes.map((n) => (n.type === 'approval' ? { ...n, config: { question } } : n)),
    edges,
    roles,
    budget: { maxNodes: 12, maxConcurrency: 2, maxDurationMs: 900000, maxExpansions: 0 },
  };
  const graph = {
    version: 'graph.v1',
    definition,
    runId,
    revision: 9,
    status: 'waiting-input',
    startedAt,
    updatedAt,
    input: { date: '08.16' },
    expansions: {},
    nodes: {},
    events: [],
  };
  for (const [i, n] of nodes.entries()) {
    const start = startedAt + 1000 * [0, 23, 23, 59, 81][i],
      end = notes[i] ? startedAt + 1000 * [23, 54, 59, 81][i] : undefined;
    const a = {
      id: n.id + ':1',
      creationKey: runId + ':' + n.id + ':1',
      startedAt: start,
      endedAt: end,
      status: end ? 'succeeded' : 'running',
    };
    graph.nodes[n.id] = {
      id: n.id,
      status: end ? 'succeeded' : 'waiting-input',
      startedAt: start,
      endedAt: end,
      attempts: [a],
      output: notes[i] ? { text: notes[i] } : undefined,
    };
    graph.events.push({
      type: end ? 'node-completed' : 'approval-requested',
      seq: i + 1,
      at: end || start,
      nodeId: n.id,
      attemptId: a.id,
      detail: notes[i] || question,
    });
  }
  const run = {
    runId,
    name: flowName,
    status: 'waiting',
    phase: t('确认发布', 'Release approval'),
    waiting: 'input',
    delegates: '4/4',
    activeMinutes: 1,
    startedAt,
    updatedAt,
    graphStatus: graph.status,
    graph,
    log: graph.events.map((e) => ({ ts: e.at, text: e.detail })),
    pendingAsk: {
      to: 'human',
      nodeId: 'approval',
      attemptId: 'approval:1',
      askId: 'publish-release',
      question,
      options: [t('批准', 'Approve'), t('拒绝', 'Reject')],
    },
  };
  const row = {
    runId,
    workflowId: id,
    name: flowName,
    status: run.status,
    graphStatus: graph.status,
    startedAt,
    needsInput: true,
    completedNodes: 4,
    totalNodes: 5,
  };
  nav.runs = [row];
  Object.assign(nav.definitions.at(-1), { activeCount: 1, needsInput: true });
  details.runs = [row];
  return { run, descendants: [] };
};
