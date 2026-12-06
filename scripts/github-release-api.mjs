import { createReadStream } from 'node:fs';

export function githubReleaseApi(repository, token, fetchResponse = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('Set GITHUB_REPOSITORY to owner/repo.');
  const repoPath = `/repos/${repository}`;
  const apiRoot = `https://api.github.com${repoPath}/`;

  async function request(url, { method = 'GET', json, file, allowMissing = false } = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'muster-console-release'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const options = {
      method, headers, redirect: 'error',
      signal: AbortSignal.timeout(file ? 300_000 : 30_000)
    };
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(json);
    } else if (file) {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Length'] = String(file.bytes);
      options.body = createReadStream(file.absolute);
      options.duplex = 'half';
    }
    const response = await fetchResponse(url, options);
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`GitHub ${method} ${url.pathname} failed (${response.status}): ${error.message ?? response.statusText}`);
    }
    return response.status === 204 ? null : response.json();
  }

  const api = (resource, options) => request(new URL(resource, apiRoot), options);
  async function list(resource) {
    const items = [];
    for (let page = 1; ; page++) {
      const batch = await api(`${resource}?per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  async function tagCommit(tag) {
    let target = (await api(`git/ref/tags/${encodeURIComponent(tag)}`, { allowMissing: true }))?.object;
    if (!target) return null;
    while (target.type === 'tag') target = (await api(`git/tags/${target.sha}`)).object;
    if (target.type !== 'commit') throw new Error(`Git tag ${tag} does not reference a commit.`);
    return target.sha;
  }

  return {
    tagCommit,
    createTag: (tag, sha) => api('git/refs', { method: 'POST', json: { ref: `refs/tags/${tag}`, sha } }),
    releases: () => list('releases'),
    async mainPushRuns(sha) {
      const query = new URLSearchParams({ event: 'push', branch: 'main', head_sha: sha });
      return (await api(`actions/workflows/release-quality.yml/runs?${query}`)).workflow_runs;
    },
    async latestRunJobs(id) {
      return (await api(`actions/runs/${id}/jobs?filter=latest&per_page=100`)).jobs;
    },
    assets: id => list(`releases/${id}/assets`),
    draft: body => api('releases', { method: 'POST', json: body }),
    publish: (id, body) => api(`releases/${id}`, { method: 'PATCH', json: body }),
    deleteStarter: id => api(`releases/assets/${id}`, { method: 'DELETE' }),
    upload(id, asset) {
      const url = new URL(`https://uploads.github.com${repoPath}/releases/${id}/assets`);
      url.searchParams.set('name', asset.name);
      return request(url, { method: 'POST', file: asset });
    }
  };
}
