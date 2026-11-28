const tagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/;

export function parseReleaseTag(tag) {
  const match = typeof tag === 'string' && tagPattern.exec(tag);
  if (!match) return null;
  const [, major, minor, patch, beta] = match;
  return { tag, version: tag.slice(1), base: [major, minor, patch].join('.'),
    numbers: [major, minor, patch].map(BigInt), beta: beta ? BigInt(beta) : null };
}

export function compareReleaseTags(left, right) {
  for (let index = 0; index < left.numbers.length; index++) {
    if (left.numbers[index] !== right.numbers[index]) return left.numbers[index] < right.numbers[index] ? -1 : 1;
  }
  if (left.beta === right.beta) return 0;
  if (left.beta === null) return 1;
  if (right.beta === null) return -1;
  return left.beta < right.beta ? -1 : 1;
}

function published(releases, channel) {
  return releases
    .filter(release => release.draft === false && release.prerelease === (channel === 'beta'))
    .map(release => parseReleaseTag(release.tag_name))
    .filter(tag => tag && (tag.beta !== null) === (channel === 'beta'))
    .sort(compareReleaseTags);
}

export function latestPublishedRelease(releases, channel) {
  return published(releases, channel).at(-1);
}

export function planRelease({ releases, tags = [], projectVersion, channel = 'beta', target }) {
  const stable = latestPublishedRelease(releases, 'stable');
  const beta = latestPublishedRelease(releases, 'beta');
  if (channel === 'stable') {
    const candidate = target ? published(releases, 'beta').find(item => item.tag === target) : beta;
    if (!candidate) throw new Error('A stable release requires a published Beta candidate.');
    const formal = parseReleaseTag(`v${candidate.base}`);
    if (stable && compareReleaseTags(formal, stable) < 0) {
      throw new Error(`${candidate.tag} is older than the current stable release ${stable.tag}.`);
    }
    const alreadyPublished = stable?.tag === formal.tag;
    const alreadyReserved = !alreadyPublished &&
      (tags.includes(formal.tag) || releases.some(release => release.tag_name === formal.tag));
    return { channel, tag: formal.tag, version: formal.version, sourceBeta: candidate.tag,
      alreadyPublished, alreadyReserved };
  }
  if (channel !== 'beta') throw new Error('Choose the beta or stable release channel.');
  const project = parseReleaseTag(`v${projectVersion}`);
  const explicitBase = target ? parseReleaseTag(`v${target}`) : null;
  if (target && (!explicitBase || explicitBase.beta !== null)) throw new Error('The Beta target must be an X.Y.Z version.');

  let base = explicitBase?.base;
  if (!base) {
    if (beta && (!stable || compareReleaseTags(beta, stable) > 0)) base = beta.base;
    else if (stable) {
      const [major, minor, patch] = stable.numbers;
      base = `${major}.${minor}.${patch + 1n}`;
    } else base = project?.base;
  }
  if (!base) throw new Error('Set the first release target to an X.Y.Z version.');

  const reserved = [...tags, ...releases.map(release => release.tag_name)]
    .map(parseReleaseTag)
    .filter(item => item?.base === base)
    .sort(compareReleaseTags);
  if (reserved.at(-1)?.beta === null) throw new Error(`The stable tag v${base} is already reserved.`);
  const sequence = (reserved.at(-1)?.beta ?? 0n) + 1n;
  const next = parseReleaseTag(`v${base}-beta.${sequence}`);
  assertNewerRelease(next, releases);
  return { channel, tag: next.tag, version: next.version, alreadyPublished: false };
}

export function assertNewerRelease(candidate, releases) {
  for (const channel of candidate.beta === null ? ['stable'] : ['stable', 'beta']) {
    const latest = latestPublishedRelease(releases, channel);
    if (latest && compareReleaseTags(candidate, latest) <= 0) {
      throw new Error(`${candidate.tag} must be newer than the published release ${latest.tag}.`);
    }
  }
}
