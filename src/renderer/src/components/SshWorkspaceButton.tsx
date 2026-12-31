import React, { useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { randomUuid } from '../../../shared/randomUuid';
import { deviceLabel, sshAddress, type SshAuth, type SshDiscoverInput, type SshConnectReply, type SshDiscoverReply, type SshWorkspaceProfile } from '../../../shared/sshWorkspace';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { useNativeDialog } from '../hooks/useNativeDialog';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { isWebGateway } from '../webGatewayEnvironment';
import { BrandLoading } from './BrandLoader';
import { CustomSelect } from './CustomSelect';
import { IconChevronRight, IconClose, IconDevices, IconExternalLink, IconFolder, IconPlus, IconRefresh, IconShield, IconTerminal } from './icons';
import { StatusBadge } from './StatusBadge';
import { DeviceSharing } from './DeviceSharing';
import { usePresence, usePresenceValue } from './motion';
import '../styles/ssh-workspace.css';

type Profile = SshWorkspaceProfile;
type Challenge = Extract<SshConnectReply, { fingerprint: string }>;
type Discovery = Extract<SshDiscoverReply, { choices: unknown }>;
type Confirm = { action: 'disconnect' | 'forget'; profile: Profile };

function isChallenge(reply: SshDiscoverReply): reply is Challenge {
  return !reply.ok && 'fingerprint' in reply && typeof reply.fingerprint === 'string';
}

/** Keep the outgoing step inert and out of normal flow during its exit. */
function Step({ children }: { children: React.ReactElement | null }) {
  const { presence, value } = usePresenceValue(children);
  if (!presence.mounted) return null;
  return <div className="ssh-ws-step mp-panel" {...presence.spread} aria-hidden={!children}
    ref={element => { element?.toggleAttribute('inert', !children); }}>{value}</div>;
}

export function SshWorkspaceButton({ disabled, onConnected, workspaceId, onOpen }: {
  disabled?: boolean; onConnected?: () => void; workspaceId?: string; onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const heading = useId();
  const presence = usePresence(open);
  const pending = useRef<string | null>(null);
  const cancel = useCallback(() => {
    const requestId = pending.current;
    pending.current = null;
    if (requestId) void window.api.sshWorkspace.cancel(requestId).catch(() => {});
  }, []);
  const bind = useCallback((node: HTMLDialogElement | null) => {
    dialog.current = node;
    if (!node) cancel();
  }, [cancel]);
  const dismiss = () => { cancel(); setOpen(false); };
  useOverlayDismiss(open && presence.mounted && presence.stage !== 'out', dismiss);
  useNativeDialog(dialog, presence.mounted, open);

  if (isWebGateway()) return null;
  const label = workspaceId ? t('执行设备') : t('打开远程工作区');
  return <>
    <button type="button" className={workspaceId ? 'agent-chat-clear-btn agent-panel-icon-btn' : 'btn ssh-ws-trigger'} disabled={disabled}
      aria-haspopup="dialog" aria-label={label} title={workspaceId ? label : t('连接另一台电脑上的集序工作区')}
      onClick={() => { onOpen?.(); setOpen(true); }}>
      {workspaceId ? <IconDevices size={18} /> : <><IconExternalLink size={15} />{label}</>}
    </button>
    {createPortal(
      <dialog ref={bind} className="modal ssh-ws-dialog mp-panel" {...presence.spread} data-overlay-root data-select-portal
        aria-labelledby={heading} closedby="closerequest" onCancel={event => { event.preventDefault(); dismiss(); }}
        onClose={event => { if (!event.currentTarget.open) dismiss(); }}
        onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        {presence.mounted && <>
          <div className="modal-head">
            <h1 id={heading}>{label}</h1>
            <button type="button" className="modal-close" aria-label={t('关闭')} onClick={dismiss}><IconClose size={16} /></button>
          </div>
          <Manager open={open} pending={pending} workspaceId={workspaceId}
            onDismiss={dismiss} onConnected={() => { dismiss(); onConnected?.(); }} />
        </>}
      </dialog>, document.body
    )}
  </>;
}

export function DeviceManager({ workspaceId }: { workspaceId?: string }) {
  const pending = useRef<string | null>(null);
  const cancel = useCallback(() => {
    const request = pending.current;
    pending.current = null;
    if (request) void window.api.sshWorkspace.cancel(request).catch(() => {});
  }, []);
  const bind = useCallback((element: HTMLDivElement | null) => { if (!element) cancel(); }, [cancel]);
  return <div ref={bind} className="device-manager">
    <Manager open inline workspaceId={workspaceId} pending={pending} onDismiss={cancel} onConnected={cancel} />
  </div>;
}

function Manager({ open, pending, onDismiss, onConnected, workspaceId, inline }: {
  workspaceId?: string; inline?: boolean;
  open: boolean; pending: React.MutableRefObject<string | null>; onDismiss: () => void; onConnected: () => void;
}) {
  const { t } = useTranslation();
  const owner = useRequestOwner(open ? workspaceId ?? true : false);
  const id = useId();
  const [revision, refresh] = React.useReducer(n => n + 1, 0);
  useIpcEvent(open ? 'sshWorkspace:changed' : null, refresh);
  const query = useAsyncQuery(open ? [revision] : null, () => window.api.sshWorkspace.list());
  const [selected, setSelected] = useState<Profile | 'new' | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [picker, setPicker] = useState<{ discovery: Discovery; profile: Profile }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const profiles = query.data?.ok ? query.data.profiles : undefined;
  const loadError = query.error ? t('无法读取 SSH 连接记录，请重试。') : query.data?.ok === false ? query.data.error : '';
  const deviceMode = !!workspaceId || !!inline;
  const showLogin = !!selected || (!inline && profiles?.length === 0);
  const listing = open && !showLogin && !confirm && !picker;
  const active = useAsyncQuery(listing && !workspaceId && profiles?.length ? [revision] : null,
    async () => (await window.api.workspaces.list()).activeWorkspaceId);
  const scope = workspaceId || active.data;
  const info = useAsyncQuery(listing && scope && profiles?.length ? [scope, revision] : null,
    () => window.api.sshWorkspace.overview(scope!));
  const overview = info.data?.ok ? info.data.overview : undefined;
  const select = (profile: typeof selected) => { setSelected(profile); setError(''); };
  const attached = () => { select(null); refresh(); };
  const back = () => {
    const request = pending.current;
    pending.current = null;
    if (request) void window.api.sshWorkspace.cancel(request).catch(() => {});
    setPicker(undefined);
    setConfirm(null);
    setBusy(false);
    select(null);
  };
  useOverlayDismiss(!!inline && !!(selected || picker || confirm), back);

  async function browse(profile: Profile, choiceId?: string) {
    if (busy || !open) return;
    const request = choiceId ? pending.current : randomUuid();
    if (!request) return;
    pending.current = request;
    const generation = owner.begin();
    setBusy(true);
    setError('');
    try {
      const reply = choiceId ? await window.api.sshWorkspace.select(request, choiceId)
        : await window.api.sshWorkspace.browse(profile.id, request);
      if (!owner.isCurrent(generation) || pending.current !== request) return;
      if (reply.ok && 'choices' in reply) { setPicker({ discovery: reply, profile }); return; }
      pending.current = null;
      setPicker(undefined);
      if (!reply.ok) setError(reply.error);
      else onConnected();
    } catch {
      if (owner.isCurrent(generation) && pending.current === request) { back(); setError(t('无法打开远端工作区，请重新查找。')); }
    } finally { if (owner.isCurrent(generation)) setBusy(false); }
  }

  async function manage(action: 'focus' | Confirm['action'], profile: Profile) {
    if (busy || !open) return;
    const generation = owner.begin();
    setError('');
    setBusy(true);
    try {
      const reply = await window.api.sshWorkspace[action](profile.id);
      if (!owner.isCurrent(generation)) return;
      if (!reply.ok) { setError(reply.error); return; }
      if (action === 'focus') onConnected();
      else { setConfirm(null); refresh(); }
    } catch {
      if (owner.isCurrent(generation)) setError(t('操作失败，请重试。'));
    } finally {
      if (owner.isCurrent(generation)) setBusy(false);
    }
  }

  return <div className="ssh-ws-body">
    {!profiles && !loadError && <BrandLoading>{t('正在读取 SSH 连接…')}</BrandLoading>}
    {loadError && <div role="alert" className="ssh-ws-error">{loadError} <button type="button" className="btn"
      disabled={query.loading} onClick={refresh}>{t('重试')}</button></div>}
    <Step>{profiles && !showLogin && !confirm && !picker ? <>
      {!profiles.length && <p className="ssh-ws-hint">{t('添加一台运行集序的电脑，打开它的工作区或让它分担任务。')}</p>}
      {workspaceId && !inline && <p className="ssh-ws-hint">{t('本机负责调度。第一个任务在本机执行，后续独立任务可分给已开启的设备。')}</p>}
      {info.data?.ok === false && <p role="alert" className="ssh-ws-error">{info.data.error}</p>}
      {info.error ? <p role="alert" className="ssh-ws-error">{t('无法检查仓库，请重新连接设备。')}</p> : null}
      <ul className="device-list">
        {profiles.map((profile, i) => <li key={profile.id}>
          <div className="device-heading">
            <IconDevices size={19} />
            <div className="ssh-ws-info" id={id + '-target-' + profile.id}>
              <div className="device-name"><h3 title={deviceLabel(profile)}><bdi>{deviceLabel(profile)}</bdi></h3>
                <StatusBadge className={profile.state === 'connected' ? 'success' : 'muted'}
                  label={profile.state === 'connected' ? t('已连接') : profile.state === 'interrupted' ? t('连接中断') : t('未连接')} />
              </div>
              <small dir="ltr" title={sshAddress(profile)}>SSH · <bdi>{sshAddress(profile)}</bdi> · {t('网页端口 {{port}}', { port: profile.webPort })}</small>
            </div>
          <div className="ssh-ws-controls">
            {(profile.state !== 'connected' || profile.windowOpen || !profile.automatic) &&
            <button type="button" className="btn" disabled={busy} autoFocus={!inline && i === 0}
              aria-describedby={id + '-target-' + profile.id}
              onClick={() => profile.state === 'connected' ? void manage('focus', profile) : select(profile)}>
              {profile.state === 'connected' ? t('打开窗口') : profile.state === 'interrupted' ? t('重新连接') : t('连接')}
            </button>}
            <button type="button" className="btn ghost" disabled={busy} aria-describedby={id + '-target-' + profile.id} onClick={() => {
              setError(''); setConfirm({ action: profile.state === 'offline' ? 'forget' : 'disconnect', profile });
            }}>{profile.state === 'offline' ? t('忘记') : t('断开')}</button>
          </div>
          </div>
          {profile.error && <p className="ssh-ws-error">{profile.error}</p>}
          {profile.automatic && profile.state === 'connected' && <div className="device-action">
            <span className="device-icon"><IconExternalLink size={17} /></span>
            <div className="device-copy"><h4>{t('打开远程工作区')}</h4>
              <p>{t('在新窗口继续 {{host}} 上的会话和任务。', { host: deviceLabel(profile) })}</p></div>
            <button type="button" className="btn" disabled={busy} aria-describedby={id + '-target-' + profile.id}
              onClick={() => void browse(profile)}>{t('选择工作区…')}</button>
          </div>}
          {scope && profile.automatic && (profile.state === 'connected' || overview?.devices[profile.id]?.enabled) &&
            <DeviceSharing key={scope} profile={profile} workspaceId={scope} overview={overview}
              loading={info.loading} disabled={busy || !!info.error || info.data?.ok === false} refresh={refresh} />}
          {deviceMode && !profile.automatic && <p className="ssh-ws-hint">{t('请使用 SSH 自动发现重新添加设备，手动网址只能打开工作区。')}</p>}
        </li>)}
      </ul>
      <div className="modal-actions">
        {!!profiles.length && <button type="button" className="btn ghost" onClick={refresh} disabled={busy || info.loading}
          aria-label={t('刷新设备')}><IconRefresh size={14} />{t('刷新')}</button>}
        <button type="button" className="btn primary" disabled={busy} onClick={() => select('new')}>
          <IconPlus size={14} />{t('添加设备')}
        </button>
      </div>
    </> : null}</Step>
    <Step>{picker ? <WorkspaceChoices address={sshAddress(picker.profile)} discovery={picker.discovery} busy={busy}
      onBack={back} onPick={choiceId => void browse(picker.profile, choiceId)} /> : null}</Step>
    <Step>{confirm && <>
      <div id={id + '-confirm-target'} className="ssh-ws-info ssh-ws-confirm-target">
        <strong><bdi>{sshAddress(confirm.profile)}</bdi></strong>
        <span>{t('网页端口 {{port}}', { port: confirm.profile.webPort })}</span>
      </div>
      <p className="ssh-ws-hint">{confirm.action === 'disconnect'
        ? t('断开会关闭本机的远端窗口，请先保存草稿。远端任务会继续运行。')
        : t('将从本机移除连接记录和已保存的网址。移除该主机的最后一条记录也会清除指纹。')}</p>
      <div className="modal-actions">
        <button type="button" className="btn" disabled={busy} autoFocus onClick={() => { setError(''); setConfirm(null); }}>{t('取消')}</button>
        <button type="button" className="btn danger" disabled={busy} aria-describedby={id + '-confirm-target'}
          onClick={() => void manage(confirm.action, confirm.profile)}>
          {confirm.action === 'disconnect' ? t('断开连接') : t('忘记连接')}
        </button>
      </div>
    </>}</Step>
    <Step>{showLogin && !confirm ? <Login key={selected && selected !== 'new' ? selected.id : 'new'}
      open={open} profile={selected && selected !== 'new' ? selected : undefined} pending={pending}
      onAttached={deviceMode ? attached : undefined} onConnected={inline ? attached : onConnected}
      onDismiss={inline ? back : onDismiss} onBack={inline || profiles?.length ? () => select(null) : undefined} /> : null}</Step>
    {error && <p className="ssh-ws-error" role="alert">{error}</p>}
  </div>;
}

function Login({ open, profile, pending, onBack, onDismiss, onConnected, onAttached }: {
  onAttached?: () => void;
  open: boolean; profile?: Profile; pending: React.MutableRefObject<string | null>;
  onBack?: () => void; onDismiss: () => void; onConnected: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const owner = useRequestOwner(open);
  const [host, setHost] = useState(profile?.host ?? '');
  const [port, setPort] = useState(String(profile?.port ?? 22));
  const [username, setUsername] = useState(profile?.username ?? '');
  const [auth, setAuth] = useState<SshAuth>(profile?.auth ?? 'password');
  const [key, setKey] = useState<{ id: string; name: string }>();
  const [secret, setSecret] = useState('');
  const resuming = profile?.state === 'interrupted';
  const [manual, setManual] = useState(!!profile && !profile.automatic);
  const [discovery, setDiscovery] = useState<Discovery>();
  const [link, setLink] = useState('');
  const [remember, setRemember] = useState(profile?.hasSavedLink ?? false);
  const [challenge, setChallenge] = useState<Challenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyName = key?.name || profile?.keyName;
  const connecting = busy && pending.current !== null;
  const clearError = () => setError('');

  async function chooseKey() {
    if (!open || busy) return;
    const generation = owner.begin();
    setBusy(true);
    clearError();
    try {
      const reply = await window.api.sshWorkspace.chooseKey();
      if (!owner.isCurrent(generation)) return;
      if (!reply.ok) setError(reply.error);
      else if (reply.key) { setKey(reply.key); setSecret(''); }
    } catch {
      if (owner.isCurrent(generation)) setError(t('无法打开私钥选择器，请检查本机文件访问权限。'));
    } finally {
      if (owner.isCurrent(generation)) setBusy(false);
    }
  }

  async function connect(trust?: string) {
    if (!open || busy || pending.current || challenge?.previous) return;
    if (auth === 'key' && !keyName) { setError(t('请重新选择本机的 SSH 私钥文件。')); return; }
    const generation = owner.begin();
    const requestId = randomUuid();
    pending.current = requestId;
    const input: SshDiscoverInput = {
      requestId, profileId: profile?.id, host, port: Number(port), username, auth, trust,
      secret: auth === 'agent' ? undefined : secret, keyId: auth === 'key' ? key?.id : undefined
    };
    let choosing = false;
    setBusy(true);
    clearError();
    try {
      const reply: SshDiscoverReply = manual
        ? await window.api.sshWorkspace.connect({ ...input, link: link.trim() || undefined, rememberLink: remember })
        : await window.api.sshWorkspace.discover(input);
      if (!owner.isCurrent(generation) || pending.current !== requestId) return;
      if (reply.ok && 'choices' in reply) {
        setChallenge(undefined);
        setSecret('');
        if (onAttached && reply.choices.length && new Set(reply.choices.map(item => item.webPort)).size === 1) {
          const saved = await window.api.sshWorkspace.attach(requestId, reply.choices[0].choiceId);
          if (!owner.isCurrent(generation) || pending.current !== requestId) return;
          pending.current = null;
          if (saved.ok) onAttached();
          else setError(saved.error);
          return;
        }
        choosing = true;
        setDiscovery(reply);
        return;
      }
      pending.current = null;
      if (reply.ok) { onConnected(); return; }
      if (isChallenge(reply)) setChallenge(reply);
      else { setChallenge(undefined); setError(reply.error); }
    } catch {
      if (owner.isCurrent(generation)) {
        if (pending.current === requestId) void window.api.sshWorkspace.cancel(requestId).catch(() => {});
        setChallenge(undefined); setError(t('无法连接远端集序，请检查 SSH 和网页访问设置后重试。'));
      }
    } finally {
      if (!choosing && pending.current === requestId) pending.current = null;
      if (owner.isCurrent(generation)) setBusy(false);
    }
  }

  function backToLogin() {
    const requestId = pending.current;
    pending.current = null;
    if (requestId) void window.api.sshWorkspace.cancel(requestId).catch(() => {});
    setDiscovery(undefined);
    clearError();
  }

  async function chooseWorkspace(choiceId: string) {
    const requestId = pending.current;
    if (!open || busy || !discovery || !requestId) return;
    const generation = owner.begin();
    setBusy(true);
    try {
      const reply = await window.api.sshWorkspace[onAttached ? 'attach' : 'select'](requestId, choiceId);
      if (!owner.isCurrent(generation) || pending.current !== requestId) return;
      pending.current = null;
      if (reply.ok) { (onAttached ?? onConnected)(); return; }
      setDiscovery(undefined);
      setError(reply.error);
    } catch {
      if (owner.isCurrent(generation) && pending.current === requestId) {
        backToLogin();
        setError(t('无法打开远端工作区，请重新查找。'));
      }
    } finally {
      if (owner.isCurrent(generation)) setBusy(false);
    }
  }

  const submit = (label: string, trust?: string) => <div className="modal-actions">
    {!challenge && !resuming && <button type="button" className="btn ghost ssh-ws-mode" disabled={busy}
      aria-controls={id + '-manual'} aria-expanded={manual} onClick={() => {
        setManual(!manual);
        setLink('');
        clearError();
      }}>{manual ? t('改用自动发现') : t('手动输入网址')}</button>}
    <button type="button" className="btn" autoFocus={!!challenge} onClick={connecting ? onDismiss
      : challenge ? () => setChallenge(undefined) : onBack ?? onDismiss}>
      {connecting ? t('取消连接') : challenge || onBack ? t('返回') : t('取消')}
    </button>
    {!challenge?.previous && <button type={trust ? 'button' : 'submit'} className="btn primary" disabled={busy}
      onClick={trust ? () => void connect(trust) : undefined}>
      {connecting ? <BrandLoading size={14}>{manual || resuming ? t('正在连接…') : t('正在查找工作区…')}</BrandLoading> : label}
    </button>}
  </div>;

  return <div className="ssh-ws-body">
    <Step>{!challenge && !discovery ? <form method="post" autoComplete="off" onChange={clearError}
      onSubmit={event => { event.preventDefault(); event.stopPropagation(); void connect(); }}>
      <p className="ssh-ws-hint">{resuming ? t('重新登录 SSH，继续使用原窗口中的会话和草稿。')
        : manual ? t('在独立窗口接着使用远端的工作区、会话和任务。文件和命令都在远端处理。')
          : onAttached ? t('通过 SSH 登录运行集序的系统账号。添加设备不会打开窗口或切换远端工作区。')
          : t('用运行集序的系统账号登录，通过 SFTP 查找远端已打开的工作区。')}</p>
      <fieldset className="ssh-ws-fields" disabled={busy}>
        {profile ? <div className="ssh-ws-info">
          <strong><bdi>{sshAddress(profile)}</bdi></strong>
          <span>{t('网页端口 {{port}}', { port: profile.webPort })}</span>
        </div> : <div className="ssh-ws-pair">
          <div>
            <label htmlFor={id + '-host'}>{t('SSH 主机')}</label>
            <input className="ui-input" id={id + '-host'} placeholder={t('主机名或 IP 地址')} required
              value={host} onChange={event => setHost(event.target.value)} maxLength={253} spellCheck={false} autoFocus />
          </div>
          <div>
            <label htmlFor={id + '-port'}>{t('SSH 端口')}</label>
            <input className="ui-input" id={id + '-port'} type="number" min={1} max={65535} step={1} required
              value={port} onChange={event => setPort(event.target.value)} />
          </div>
        </div>}
        <div className={profile ? undefined : 'ssh-ws-pair auth'}>
          {!profile && <div>
            <label htmlFor={id + '-user'}>{t('SSH 用户名')}</label>
            <input className="ui-input" id={id + '-user'} required autoComplete="username"
              value={username} onChange={event => setUsername(event.target.value)} maxLength={256} spellCheck={false} />
          </div>}
          <div>
            <label htmlFor={id + '-auth'}>{t('认证方式')}</label>
            <CustomSelect id={id + '-auth'} value={auth} options={[
              { value: 'password', label: t('密码') }, { value: 'key', label: t('私钥文件') }, { value: 'agent', label: 'SSH Agent' }
            ]} disabled={busy} onChange={value => { setAuth(value as SshAuth); setSecret(''); clearError(); }} />
          </div>
        </div>
        <div className="ssh-ws-credentials">
          <div className={'acc' + (auth === 'key' ? ' is-open' : '')} aria-hidden={auth !== 'key'}>
            <div className="acc-body">
              <div className="ssh-ws-key">
                <button type="button" className="btn" disabled={auth !== 'key'} onClick={() => void chooseKey()}>{t('选择 SSH 私钥文件')}</button>
                <bdi title={keyName}>{keyName}</bdi>
              </div>
            </div>
          </div>
          <div className={'acc' + (auth !== 'agent' ? ' is-open' : '')} aria-hidden={auth === 'agent'}>
            <div className="acc-body">
              <label htmlFor={id + '-secret'}>{auth === 'key' ? t('私钥口令（可选）') : t('SSH 登录密码')}</label>
              <input className="ui-input" id={id + '-secret'} type="password" required={auth === 'password'} disabled={auth === 'agent'}
                value={secret} onChange={event => setSecret(event.target.value)} autoComplete="new-password" maxLength={8192}
                autoFocus={!!profile && auth !== 'agent'} placeholder={t('仅用于本次连接')} />
            </div>
          </div>
          <div className={'acc' + (auth === 'agent' ? ' is-open' : '')} aria-hidden={auth !== 'agent'}>
            <div className="acc-body"><p className="ssh-ws-hint">{t('使用本机 SSH Agent 中已加载的密钥。')}</p></div>
          </div>
        </div>
        <div className={'acc ssh-ws-manual' + (manual ? ' is-open' : '')} id={id + '-manual'} aria-hidden={!manual}>
          <div className="acc-body">
            <div className="ssh-ws-link">
              <label htmlFor={id + '-link'}>{t('远端集序网址')}</label>
              <input className="ui-input" id={id + '-link'} type="password" disabled={!manual} required={manual && !profile?.hasSavedLink}
                value={link} onChange={event => setLink(event.target.value)} autoComplete="off" spellCheck={false}
                maxLength={2048} aria-describedby={id + '-hint'} autoFocus={manual && !!profile && auth === 'agent'}
                placeholder={profile?.hasSavedLink ? t('已加密保存，粘贴新网址可更新') : t('粘贴包含 Token 的完整网址')} />
              <p id={id + '-hint'} className="ssh-ws-hint">{t('在远端集序的「设置 → 远程访问 → 用网址打开」复制。网址可控制整个工作台，请勿分享。')}</p>
            </div>
            <div className="ssh-ws-remember">
              <input id={id + '-remember'} type="checkbox" disabled={!manual} checked={remember} onChange={event => setRemember(event.target.checked)} />
              <label htmlFor={id + '-remember'}>{t('用本机系统凭据库加密保存网址')}</label>
            </div>
          </div>
        </div>
      </fieldset>
      {error && <p className="ssh-ws-error" role="alert">{error}</p>}
      {submit(resuming ? t('重新连接') : manual ? t('连接') : onAttached ? t('连接设备') : t('查找工作区'))}
    </form> : null}</Step>
    <Step>{challenge ? <>
      <p className="ssh-ws-host"><IconShield size={16} /><bdi>{sshAddress({ host: host.trim(), username: username.trim(), port: Number(port) })}</bdi></p>
      <p className={challenge.previous ? 'ssh-ws-error' : 'ssh-ws-hint'} role="alert">{challenge.error}</p>
      <dl className="ssh-ws-check">
        {challenge.previous && <><dt>{t('已信任的指纹')}</dt><dd><code>{challenge.previous}</code></dd></>}
        <dt>{t('远端主机指纹')}</dt><dd><code>{challenge.fingerprint}</code></dd>
      </dl>
      {challenge.previous && <p className="ssh-ws-hint">{t('确认主机密钥已更换后，先忘记该主机的所有连接，再重新添加。')}</p>}
      {submit(t('已核对，信任并连接'), challenge.fingerprint)}
    </> : null}</Step>
    <Step>{discovery ? <WorkspaceChoices discovery={discovery} busy={busy} deviceOnly={!!onAttached}
      address={sshAddress({ username: username.trim(), host: host.trim(), port: Number(port) })}
      onBack={busy ? onDismiss : backToLogin} onPick={choiceId => void chooseWorkspace(choiceId)} /> : null}</Step>
  </div>;
}

function WorkspaceChoices({ discovery, address, busy, onBack, onPick, deviceOnly }: {
  discovery: Discovery; address: string; busy: boolean; onBack: () => void; onPick: (choiceId: string) => void; deviceOnly?: boolean;
}) {
  const { t } = useTranslation();
  const groups = new Map<number, Discovery['choices']>();
  for (const item of discovery.choices) {
    const group = groups.get(item.webPort) ?? [];
    group.push(item);
    groups.set(item.webPort, group);
  }
  return <div className="ssh-ws-picker">
    <p className="ssh-ws-host"><IconTerminal size={16} /><bdi>{address}</bdi></p>
    <p className="ssh-ws-hint">{deviceOnly ? t('这台电脑有多个集序实例，请选择要连接的实例。')
      : t('选择要打开的工作区。切换会同步到远端桌面，文件和任务仍在远端。')}</p>
    {discovery.warning && <p className="ssh-ws-error" role="status">{discovery.warning}</p>}
    <div className="ssh-ws-groups">
      {[...groups].map(([port, items]) => <fieldset key={port} disabled={busy}>
        <legend>{t('网页端口 {{port}}', { port })}</legend>
        {deviceOnly ? <button type="button" className="ssh-ws-choice" onClick={() => onPick(items[0].choiceId)}>
          <IconDevices size={17} /><span className="ssh-ws-project"><bdi>{items.map(item => item.name).join(' · ')}</bdi></span>
          <IconChevronRight size={15} />
        </button> : items.map(item => <button key={item.choiceId} type="button" className="ssh-ws-choice"
          autoFocus={item === discovery.choices[0]} onClick={() => onPick(item.choiceId)}>
          <IconFolder size={17} />
          <span className="ssh-ws-project">
            <strong><bdi>{item.name}</bdi></strong>
            {item.path && item.path !== item.name && <bdi dir="ltr">{item.path}</bdi>}
          </span>
          {item.active && <span className="ssh-ws-current">{t('远端当前')}</span>}
          <IconChevronRight size={15} />
        </button>)}
      </fieldset>)}
    </div>
    <div className="modal-actions">
      {busy && <BrandLoading size={14}>{deviceOnly ? t('正在连接…') : t('正在打开工作区…')}</BrandLoading>}
      <button type="button" className="btn" onClick={onBack}>{busy ? t('取消连接') : t('返回')}</button>
    </div>
  </div>;
}
