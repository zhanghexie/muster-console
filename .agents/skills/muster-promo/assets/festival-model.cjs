let current,
  stage = 'start';
module.exports = (payload) => {
  const last = payload.messages.at(-1);
  if (last.role !== 'tool') stage = 'start';
  if (stage === 'start') {
    stage = 'query';
    return { name: 'memory_candidates', args: {} };
  }
  if (stage === 'query') {
    try {
      const items = JSON.parse(last.content);
      current = items[0];
      const draft = current.text.startsWith('{')
        ? JSON.parse(current.text)
        : {
            kind: 'stable_constraint',
            summary: current.text,
            applicability: [
              current.text.includes('冲突')
                ? '演出收藏与日程导出'
                : 'Saving favorites and exporting the schedule',
            ],
          };
      if (!draft.summary.includes('冲突') && !draft.summary.includes('conflict')) return 'No entry.';
      current.draft = draft;
    } catch {
      console.log('check format', String(last.content).slice(0, 24));
      return 'No entry.';
    }
    stage = 'evidence';
    return { name: 'memory_search', args: { candidateId: current.id, query: current.draft.summary } };
  }
  if (stage === 'evidence') {
    stage = 'commit';
    return { name: 'memory_evidence', args: { candidateId: current.id, evidenceId: 'source' } };
  }
  if (stage === 'commit') {
    stage = 'end';
    return {
      name: 'memory_commit',
      args: {
        candidateId: current.id,
        decision: 'save',
        sourceQuote: current.draft.summary,
        reason: 'Festival schedule rule for the saved sets and export examples.',
        draft: { ...current.draft, searchKeys: ['Afterglow', 'favorites', 'conflict'] },
        deletionComparisons: [],
      },
    };
  }
  console.log('receipt', /active|saved/.test(last.content), String(last.content).slice(0, 50));
  return 'Done.';
};
