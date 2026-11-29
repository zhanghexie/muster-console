export function ownMailboxWakes(resources, ctx, attachMailboxWakes) {
  ctx.sessions.onLifecycle ??= () => () => {};
  if (ctx.orchestrator) ctx.orchestrator.onEvent ??= () => () => {};
  const owner = attachMailboxWakes(ctx);
  let closing;
  const close = () => closing ??= (async () => {
    owner();
    await owner.drain();
  })();
  resources.defer(close);
  return close;
}

export function recordDirectSchedulerSends(record) {
  return async (text, workspaceId, _images, options) => {
    if (options?.schedulerWake) options.onSkipped();
    else record(text, workspaceId);
  };
}
