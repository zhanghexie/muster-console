import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_ACCOUNT_PASSWORD_LENGTH, MIN_ACCOUNT_PASSWORD_LENGTH, validNewAccountPassword } from '../../../../shared/accountSync';
import type { AccountAction, AccountResult, AccountStatus, SyncPreview, SyncSelection } from '../../../../shared/accountSync';
import { useAsyncQuery } from '../../hooks/useAsyncQuery';
import { useInterval } from '../../hooks/useInterval';
import { isWebGateway } from '../../webGatewayEnvironment';
import { usePresence, usePresenceValue } from '../motion';
import { BrandLoading } from '../BrandLoader';
import { FieldRow, Segmented, SettingsRows, SettingsSection, SettingRow, Switch } from './shared';
import './account-sync.css';

type Run = (action: AccountAction, message?: string) => Promise<boolean>;
interface Controls { status: AccountStatus; run: Run; dirty: boolean }
const when = (time: number): string => new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });

/** Unmount secrets after the closing transition. Never leave hidden controls keyboard-accessible. */
function Details({ open, children }: { open: boolean; children: ReactNode }) {
  const presence = usePresence(open);
  return <div className={`acc${open ? ' is-open' : ''}`} ref={node => { if (node) node.inert = !open; }} aria-hidden={!open || undefined}>
    <div className="acc-body">{presence.mounted && children}</div>
  </div>;
}

function CodeField({ value, set, recipient, onSend, disabled }: {
  value: string; set: (v: string) => void; recipient: string; onSend: () => Promise<boolean>; disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [cooldown, setCooldown] = useState<{ recipient: string; until: number; seconds: number }>();
  useInterval(cooldown ? 1000 : null, () => {
    if (!cooldown) return;
    const seconds = Math.ceil((cooldown.until - Date.now()) / 1000);
    setCooldown(seconds > 0 ? { ...cooldown, seconds } : undefined);
  });
  const seconds = cooldown?.recipient === recipient ? cooldown.seconds : 0;
  const send = async () => {
    if (disabled || seconds || !await onSend()) return;
    set('');
    setCooldown({ recipient, until: Date.now() + 60_000, seconds: 60 });
  };
  return <FieldRow label={t('邮箱验证码')}>
    <div className="account-line">
      <input className="s-input" inputMode="numeric" aria-label={t('邮箱验证码')} autoComplete="one-time-code"
        maxLength={8} placeholder={t('8 位数字')} value={value} onChange={e => set(e.target.value.replace(/\D/g, ''))} />
      <button type="button" className="btn" disabled={disabled || seconds > 0} onClick={send}>
        {seconds ? t('{{seconds}} 秒后重发', { seconds }) : t('发送验证码')}
      </button>
    </div>
  </FieldRow>;
}

type SignInMode = 'password' | 'register' | 'reset' | 'legacy';

function NewPasswordFields({ email, password, repeat, setPassword, setRepeat }: {
  email: string; password: string; repeat: string;
  setPassword: (value: string) => void; setRepeat: (value: string) => void;
}) {
  const { t } = useTranslation();
  const bad = !!password && !validNewAccountPassword(password, email);
  const mismatch = !!repeat && password !== repeat;
  return <>
    <FieldRow label={t('新密码')} tip={t('至少 15 个字符，可以用一句好记的话。请勿与其他账号共用。')}>
      <input className="s-input" type="password" aria-label={t('新密码')} aria-invalid={bad}
        value={password} maxLength={MAX_ACCOUNT_PASSWORD_LENGTH} autoComplete="new-password"
        onChange={e => setPassword(e.target.value)} />
      {bad && [...password.normalize('NFC')].length >= MIN_ACCOUNT_PASSWORD_LENGTH && <span className="account-danger" role="status">
        {t('请设置至少 15 个字符的独立密码，避免使用常见密码或邮箱地址。')}
      </span>}
    </FieldRow>
    <FieldRow label={t('确认新密码')}>
      <input className="s-input" type="password" aria-label={t('确认新密码')} aria-invalid={mismatch}
        value={repeat} maxLength={MAX_ACCOUNT_PASSWORD_LENGTH} autoComplete="new-password"
        onChange={e => setRepeat(e.target.value)} />
      {mismatch && <span className="account-danger" role="status">{t('两次输入的密码不一致。')}</span>}
    </FieldRow>
  </>;
}

function SignIn({ status, run, dirty, clearNotice }: Controls & { clearNotice: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<SignInMode>('password');
  const [origin, setOrigin] = useState(status.origin);
  const [email, setEmail] = useState('');
  const [label, setLabel] = useState(t('我的电脑'));
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [discard, setDiscard] = useState(false);
  const signingIn = mode === 'password';
  const reset = mode === 'reset';
  const legacy = mode === 'legacy';
  const canSend = !!origin.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canSubmit = !dirty && canSend && (signingIn ? !!password : code.length === 8 &&
    (legacy || validNewAccountPassword(password, email) && repeat === password && (!reset || discard)));
  const changeMode = (next: SignInMode) => {
    if (mode === next) return;
    setMode(next); setCode(''); setPassword(''); setRepeat(''); setDiscard(false); clearNotice();
  };
  const description = signingIn ? t('在新电脑上登录即可恢复已同步的设置和 Key。遇到冲突时会先让你确认。') :
    reset ? t('还有已登录的电脑？请在那台电脑的「管理账号」里修改密码，这样能保留云端数据。') :
    legacy ? t('仅用于已通过验证码建立的旧版账号。解锁原有数据后，请在「管理账号」中设置密码。') :
      t('用邮箱验证码注册，再选择要同步的设置和模型 Key。');
  return <SettingsSection title={reset ? t('忘记密码') : legacy ? t('旧版账号迁移') : t('Muster 账号')}
    item="account-profile" desc={description} side={reset || legacy ?
      <button type="button" className="btn ghost" onClick={() => changeMode('password')}>{t('返回登录')}</button> :
      <Segmented label={t('账号操作')} options={[{ value: 'password', label: t('登录') }, { value: 'register', label: t('注册') }]}
        value={mode} onChange={changeMode} />}>
    <form className="account-form" onSubmit={event => {
      event.preventDefault();
      if (!canSubmit) return;
      const fields = { email: email.trim(), origin, label: label.trim() || t('我的电脑') };
      if (signingIn) void run({ type: 'passwordLogin', ...fields, password });
      else if (legacy) void run({ type: 'login', ...fields, code });
      else if (reset) void run({ type: 'resetPassword', ...fields, password, code, discardCloud: true },
        t('云端数据已清空，请重新选择要同步的内容。'));
      else void run({ type: 'register', ...fields, password, code }, t('账号已创建。请选择要同步的内容。'));
      if (signingIn) setPassword('');
    }}>
      <SettingsRows>
        {status.managedOrigin ? <SettingRow title={t('账号服务')} desc={status.origin} /> :
          <FieldRow label={t('账号服务地址')} tip={t('请输入管理员提供的 HTTPS 地址。请在所有电脑上使用同一地址。')}>
            <input className="s-input" type="url" value={origin} placeholder="https://sync.example.com" autoComplete="off"
              aria-label={t('账号服务地址')} onChange={e => { setOrigin(e.target.value); setCode(''); setDiscard(false); }} />
          </FieldRow>}
        <FieldRow label={t('登录邮箱')}>
          <input className="s-input" type="email" value={email} maxLength={254} placeholder="name@example.com" autoComplete="username"
            aria-label={t('登录邮箱')} onChange={e => { setEmail(e.target.value); setCode(''); setDiscard(false); }} />
        </FieldRow>
        <Details open={signingIn}>
          <FieldRow label={t('账号密码')}>
            <input className="s-input" type="password" value={signingIn ? password : ''} autoComplete="current-password"
              maxLength={MAX_ACCOUNT_PASSWORD_LENGTH} aria-label={t('账号密码')} onChange={e => setPassword(e.target.value)} />
          </FieldRow>
        </Details>
        <Details open={reset}>
          <p className="account-note account-danger">{t('如果所有设备都已退出，验证邮箱后只能清空旧云端设置和 Key，再设置新密码。此操作无法撤销，本机配置会保留。')}</p>
          <label className="account-confirm"><input type="checkbox" checked={discard}
            onChange={e => setDiscard(e.target.checked)} />{t('我确认永久清空旧云端数据并退出其他设备')}</label>
        </Details>
        <Details open={!signingIn}>
          <CodeField value={code} set={setCode} disabled={!canSend || reset && !discard} recipient={email.trim().toLowerCase()}
            onSend={() => run({ type: 'code', email, origin, purpose: legacy ? 'legacy' : reset ? 'reset' : 'register' },
              t('验证码已发送，5 分钟内有效。'))} />
        </Details>
        <Details open={mode === 'register' || reset}>
          <NewPasswordFields {...{ email, password: signingIn ? '' : password, repeat, setPassword, setRepeat }} />
        </Details>
        <FieldRow label={t('这台电脑的名称')} tip={t('用来在其他电脑上识别这台设备。')}>
          <input className="s-input" value={label} maxLength={60} autoComplete="off"
            aria-label={t('这台电脑的名称')} onChange={e => setLabel(e.target.value)} />
        </FieldRow>
      </SettingsRows>
      <div className="account-actions">
        <button className={reset ? 'btn account-danger' : 'btn primary'} type="submit" disabled={!canSubmit}>
          {signingIn ? t('登录并恢复') : reset ? t('清空云端数据并重设密码') : legacy ? t('验证并登录') : t('创建账号')}
        </button>
        {signingIn && <button className="btn ghost" type="button" onClick={() => changeMode('reset')}>{t('忘记密码')}</button>}
        {signingIn && <button className="btn ghost" type="button" onClick={() => changeMode('legacy')}>{t('旧版账号迁移')}</button>}
      </div>
    </form>
    {!legacy && !reset && <p className="account-note">{signingIn ?
      t('请只在自己的电脑上登录。密码在本机用于解密，账号服务看不到你的模型 Key。') :
      t('请记住密码。如果忘记密码且没有已登录的电脑，云端的设置和 Key 将无法找回。')}</p>}
  </SettingsSection>;
}

function Unlock({ status, run }: Controls) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  return <SettingsSection title={t('授权这台电脑')} desc={t('在已授权的电脑上打开「账号与同步」，刷新设备列表，输入下面的校验码并批准。')}>
    <SettingsRows>
      <SettingRow title={t('设备校验码')} stacked>
        <code className="account-code">{status.approvalCode}</code>
        <button type="button" className="btn" onClick={() => void run({ type: 'refresh' })}>{t('已批准，重新检查')}</button>
      </SettingRow>
      <FieldRow label={t('旧电脑不在身边？')} tip={t('可以用首次同步时保存的恢复码解锁。')}>
        <div className="account-line">
          <input className="s-input" type="password" autoComplete="off" placeholder="MS1-…" aria-label={t('恢复码')}
            maxLength={120} value={code} onChange={e => setCode(e.target.value)} />
          <button type="button" className="btn primary" disabled={!code.trim()} onClick={() => {
            void run({ type: 'recover', code }); setCode('');
          }}>{t('用恢复码解锁')}</button>
        </div>
      </FieldRow>
    </SettingsRows>
  </SettingsSection>;
}

function Options({ status, run, dirty, draft, setDraft }: Controls & {
  draft?: SyncSelection; setDraft: (selection: SyncSelection) => void;
}) {
  const { t } = useTranslation();
  const providers = status.providers.filter(p => !p.excluded && (p.localKey || p.cloudKey));
  const excluded = status.providers.filter(p => p.excluded);
  const { preferences, models, keys } = draft ?? status.selection;
  const selected = keys.filter(id => providers.some(p => p.id === id));
  const toggleAll = selected.length === providers.length;
  return <SettingsSection title={t('同步内容')} desc={t('只同步已保存的设置。工作区、文件、会话和远程配对保留在本机。')}>
    <SettingsRows>
      <SettingRow title={t('界面偏好')} desc={t('内置主题、语言、界面字号和等待提示')}>
        <Switch label={t('界面偏好')} checked={preferences} onChange={next => setDraft({ models, preferences: next, keys })} />
      </SettingRow>
      <SettingRow title={t('模型配置')} desc={t('内置和自定义服务商、HTTPS 中转地址、模型、显示名称、参数及默认模型')}>
        <Switch label={t('模型配置')} checked={models} onChange={next => setDraft({ preferences, models: next, keys: [] })} />
      </SettingRow>
    </SettingsRows>
    <Details open={models}>
      <SettingsRows>
        <SettingRow title={t('同步 API Key')} desc={t('按服务商选择。所有已授权电脑都能解密已上传的 Key。关闭开关只会停止本机同步。')}>
          {providers.length > 1 && <button type="button" className="btn tiny" onClick={() =>
            setDraft({ preferences, models, keys: toggleAll ? [] : providers.map(p => p.id) })}>
            {toggleAll ? t('取消全选') : t('全选 Key')}
          </button>}
        </SettingRow>
        {providers.map(p => <SettingRow key={p.id} title={p.name} desc={<div className="account-line">
          {p.customHost && <span dir="ltr">{p.customHost}</span>}
          <span>{p.differentAddress ? t('两端地址不同，请在预览中选择') : p.localKey && p.cloudKey ? t('本机和云端都有 Key') : p.localKey ? t('本机有 Key') : t('云端有 Key，可恢复')}</span>
          {p.cloudKey && <button className="btn ghost tiny" type="button" disabled={dirty}
            onClick={() => void run({ type: 'removeKey', provider: p.id })}>{t('移除云端 Key')}</button>}
        </div>}>
          <Switch label={p.name + ' · API Key'} checked={selected.includes(p.id)} onChange={next =>
            setDraft({ preferences, models, keys: next ? [...selected, p.id] : selected.filter(id => id !== p.id) })} />
        </SettingRow>)}
        {!providers.length && <p className="account-note">{t('当前没有可同步的 API Key。')}</p>}
      </SettingsRows>
      {excluded.length > 0 && <div className="account-note">{t('已跳过以下服务商。请使用不含登录信息、查询参数或片段的 HTTPS 地址。本机地址和不支持的配置不会同步。')}
        {excluded.map(p => <div className="account-line" key={p.id}>
          {p.name}
          {p.cloudKey && <button className="btn ghost tiny" type="button" disabled={dirty}
            onClick={() => void run({ type: 'removeKey', provider: p.id })}>{t('移除云端 Key')}</button>}
        </div>)}
      </div>}
      {selected.length > 0 && <p className="account-note">{t('开启后，本机保存的全部模型 Key 将由系统凭据库保护，退出账号后仍然有效。')}</p>}
    </Details>
    <div className="account-actions">
      <button type="button" className="btn primary" disabled={dirty || !preferences && !models}
        onClick={() => void run({ type: 'preview', selection: { preferences, models, keys: models ? selected : [] } })}>
        {status.paused ? t('预览并恢复同步') : t('预览同步')}
      </button>
      {status.enabled && !status.paused && <button className="btn" type="button"
        onClick={() => void run({ type: 'pause' }, t('已暂停这台电脑的自动同步。'))}>{t('暂停同步')}</button>}
    </div>
    {draft && <p className="account-note">{t('确认预览后，新的同步范围才会生效。')}</p>}
  </SettingsSection>;
}

function Devices({ status, run, dirty }: Controls) {
  const { t } = useTranslation();
  const [codes, setCodes] = useState<Record<string, string>>({});
  return <SettingsSection title={t('登录设备')} desc={status.passwordEnabled ? t('这些电脑可以读取同步的 Key。设备丢失时请修改密码并更换可能泄露的 Key。') : t('只批准你正在使用的电脑。批准后，这台电脑可以读取所有已同步的设置和 Key。')}>
    <SettingsRows>{status.devices.map(device => {
      const current = device.id === status.device;
      const code = codes[device.id] ?? '';
      return <SettingRow key={device.id} title={device.label}
        desc={[(current ? t('当前设备') : device.trusted ? (status.passwordEnabled ? t('已登录') : t('已授权')) : status.passwordEnabled ? t('正在登录') : t('待批准')), when(device.seen)].join(' · ')}
        stacked={!current && !device.trusted}>
        {!current && <>
          {!device.trusted && !status.passwordEnabled && <>
            <input className="s-input" value={code} maxLength={64} autoComplete="off" spellCheck={false}
              aria-label={t('新电脑上的校验码')} placeholder={t('新电脑上的校验码')}
              onChange={event => setCodes({ ...codes, [device.id]: event.target.value })} />
            <button className="btn" type="button" disabled={!code.trim()} onClick={() => {
              setCodes({ ...codes, [device.id]: '' });
              void run({ type: 'approve', device: device.id, code }, t('已批准，请在新电脑上重新检查。'));
            }}>{t('批准设备')}</button>
          </>}
          <button className="btn ghost" type="button" disabled={dirty}
            onClick={() => void run({ type: 'revoke', device: device.id })}>{t('移除设备')}</button>
        </>}
      </SettingRow>;
    })}</SettingsRows>
  </SettingsSection>;
}

function AccountActions({ status, run, dirty }: Controls) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState<'undo' | 'delete' | 'logout' | 'password' | null>(null);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const toggle = (target: typeof confirm) => {
    setConfirm(confirm === target ? null : target); setCode(''); setPassword(''); setRepeat('');
  };
  return <SettingsSection title={t('管理账号')}>
    <div className="account-line">
      {(status.state === 'ready' || status.state === 'empty') && <button type="button" className="btn"
        disabled={dirty} aria-expanded={confirm === 'password'} onClick={() => toggle('password')}>
        {status.passwordEnabled ? t('修改密码') : t('设置账号密码')}
      </button>}
      {status.canUndo && <button type="button" className="btn" disabled={dirty} aria-expanded={confirm === 'undo'}
        onClick={() => toggle('undo')}>{t('撤销上次恢复')}</button>}
      <button type="button" className="btn" aria-expanded={confirm === 'logout'} onClick={() => toggle('logout')}>{t('退出登录')}</button>
      <button type="button" className="btn ghost account-danger" aria-expanded={confirm === 'delete'}
        onClick={() => toggle('delete')}>{t('删除云端账号')}</button>
    </div>
    <Details open={confirm === 'password'}>
      <p className="account-note">{status.passwordEnabled
        ? t('验证邮箱后可修改密码。云端设置和 Key 会保留，其他电脑需要用新密码重新登录。')
        : t('验证邮箱后可设置新密码。保留云端内容，其他电脑将退出，旧密码和旧版恢复码随即失效。')}</p>
      <div className="account-form">
        <CodeField value={code} set={setCode} recipient={status.email!}
          onSend={() => run({ type: 'code', email: status.email!, purpose: 'change' }, t('验证码已发送，5 分钟内有效。'))} />
        <NewPasswordFields email={status.email!} {...{ password, repeat, setPassword, setRepeat }} />
        <div className="account-actions">
          <button type="button" className="btn primary" disabled={dirty || code.length !== 8 ||
            !validNewAccountPassword(password, status.email!) || repeat !== password}
            onClick={async () => {
              if (await run({ type: 'setPassword', password, code }, t('密码已更新，其他设备已退出。'))) toggle(null);
            }}>{t('保存密码并退出其他设备')}</button>
        </div>
      </div>
    </Details>
    <Details open={confirm === 'undo'}>
      <p className="account-note">{t('将还原上次恢复前的本机设置并暂停同步，云端数据保持不变。')}</p>
      <button type="button" className="btn" disabled={dirty} onClick={() => {
        toggle(null); void run({ type: 'undo' }, t('已还原本机设置并暂停同步。'));
      }}>{t('确认撤销')}</button>
    </Details>
    <Details open={confirm === 'logout'}>
      <p className="account-note">{status.passwordEnabled ? t('本机的设置和 Key 会保留。请确认记得密码，重新登录时需要用它解密。') :
        t('退出后本机的设置和模型 Key 会保留。再次登录需要其他电脑批准或使用恢复码。')}</p>
      <div className="account-line">
        <button type="button" className="btn" onClick={() => void run({ type: 'logout' })}>{t('确认退出')}</button>
        {(status.state === 'offline' || status.error) && <button type="button" className="btn ghost"
          onClick={() => void run({ type: 'disconnect' }, t('已清除本机登录信息。请在其他电脑移除此设备。'))}>{t('仅清除本机登录信息')}</button>}
      </div>
    </Details>
    <Details open={confirm === 'delete'}>
      <p className="account-note">{t('这会永久删除云端设置、Key 和设备记录，所有电脑将退出账号。本机已保存的设置和 Key 会保留。')}</p>
      <CodeField value={code} set={setCode} recipient={status.email!}
        onSend={() => run({ type: 'code', email: status.email! }, t('验证码已发送，5 分钟内有效。'))} />
      <button type="button" className="btn account-danger" disabled={code.length !== 8}
        onClick={() => { setCode(''); void run({ type: 'delete', code }, t('已删除云端账号。')); }}>{t('永久删除云端账号')}</button>
    </Details>
  </SettingsSection>;
}

function Review({ status, preview, dirty, run, cancel }: Controls & { preview: SyncPreview; cancel: () => void }) {
  const { t } = useTranslation();
  const [savedCode, setSaved] = useState(false);
  const [password, setPassword] = useState('');
  const [copy, setCopy] = useState('');
  const [conflicts, choose] = useState<Record<string, 'local' | 'cloud'>>({});
  const { changes, removingDevice, removingKey, recoveryCode } = preview;
  const device = status.devices.find(d => d.id === removingDevice);
  const provider = status.providers.find(p => p.id === removingKey);
  const conflictsLeft = changes.some(c => c.action === 'conflict' && !conflicts[c.id]);
  const actions = {
    upload: t('上传到云端'), restore: t('恢复到本机'), deleteCloud: t('从云端删除'), deleteLocal: t('从本机删除'), conflict: t('选择要保留的版本')
  };
  const choice = (source: 'local' | 'cloud') => choose(Object.fromEntries(
    changes.filter(c => c.action === 'conflict').map(c => [c.id, source])
  ));
  const title = device ? t('移除设备') : provider ? t('移除云端 Key') : t('同步预览');
  const submit = device || provider ? t('确认移除') : t('确认同步');
  return <>
    <SettingsSection title={title} side={<button type="button" className="btn ghost" onClick={cancel}>{t('返回')}</button>}>
      {device && <SettingRow title={device.label} desc={t('移除后将停止此设备的访问。已复制的 Key 仍可能有效，设备丢失时请到服务商处更换 Key。')} />}
      {provider && <SettingRow title={provider.name + ' · API Key'} desc={t('当前电脑保留这个 Key 并停止同步它。其他电脑会在同步前提示确认删除。')} />}
      {!device && !provider && <>
        {!changes.some(c => c.differentAddress) && changes.filter(c => c.action === 'conflict').length > 1 && <div className="account-line">
          <button className="btn tiny" type="button" onClick={() => choice('local')}>{t('冲突项全部保留本机')}</button>
          <button className="btn tiny" type="button" onClick={() => choice('cloud')}>{t('冲突项全部使用云端')}</button>
        </div>}
        <SettingsRows>
          {!!preview.retainedProviders?.length && <p className="account-note">
            {t('以下服务商的 Key 未勾选，两端配置均已保留。要处理差异，请返回并勾选对应的 Key。')} {preview.retainedProviders.join(' · ')}
          </p>}
          {changes.length === 0 && !preview.retainedProviders?.length && <p className="account-note">{t('两端内容一致。确认后将按所选范围自动同步。')}</p>}
          {changes.map(item => <SettingRow key={item.id} title={item.title}
            stacked={item.action === 'conflict'}
            desc={<><strong>{item.differentAddress
              ? t('两端地址不同。所选配置和 Key 将替换另一端的配置和 Key。若所选一端没有 Key，另一端的 Key 也会被清除。')
              : actions[item.action]}</strong><br />{t('本机')} · <bdi>{item.local}</bdi><br />{t('云端')} · <bdi>{item.cloud}</bdi></>}>
            {item.action === 'conflict' && <div className="account-line" role="group" aria-label={item.title}>
              <button className="btn" type="button" aria-pressed={conflicts[item.id] === 'local'}
                onClick={() => choose({ ...conflicts, [item.id]: 'local' })}>{t('保留本机')}</button>
              <button className="btn" type="button" aria-pressed={conflicts[item.id] === 'cloud'}
                onClick={() => choose({ ...conflicts, [item.id]: 'cloud' })}>{t('使用云端')}</button>
            </div>}
          </SettingRow>)}
        </SettingsRows>
      </>}
    </SettingsSection>
    {preview.requirePassword && <FieldRow label={t('账号密码')} tip={t('输入当前密码，更新其他设备的加密密钥。')}>
      <input className="s-input" type="password" aria-label={t('账号密码')} value={password} autoComplete="current-password"
        maxLength={MAX_ACCOUNT_PASSWORD_LENGTH} onChange={e => setPassword(e.target.value)} />
    </FieldRow>}
    {recoveryCode && <SettingsSection title={device ? t('保存新恢复码') : t('保存恢复码')}
      desc={device ? t('移除后旧恢复码将失效。请先离线保存新的恢复码。') :
        t('这串恢复码只在这里显示。丢失所有已授权电脑和恢复码后，无法找回云端的设置和 Key。')}>
      <code className="account-code">{recoveryCode}</code>
      <div className="account-line">
        <button type="button" className="btn tiny" onClick={async () => {
          try { await navigator.clipboard.writeText(recoveryCode); setCopy(t('已复制，请妥善保管。')); }
          catch { setCopy(t('无法写入剪贴板，请手动复制。')); }
        }}>{t('复制恢复码')}</button>
        <span role="status">{copy}</span>
      </div>
      <label className="account-confirm">
        <input type="checkbox" checked={savedCode} onChange={e => setSaved(e.target.checked)} />
        {t('我已离线保存恢复码')}
      </label>
    </SettingsSection>}
    <div className="account-actions">
      <button className="btn primary" type="button" disabled={dirty || conflictsLeft || !!recoveryCode && !savedCode || !!preview.requirePassword && !password}
        onClick={() => void run({ type: 'apply', ticket: preview.ticket, savedCode, conflicts, ...(preview.requirePassword && { password }) },
          device ? t('已移除设备。') : provider ? t('已移除云端 Key。') : t('已同步，后续更改将在保存后自动同步。'))}>{submit}</button>
      <button className="btn ghost" type="button" onClick={cancel}>{t('取消')}</button>
    </div>
  </>;
}

function Summary({ status, run }: Controls) {
  const { t } = useTranslation();
  const device = status.devices.find(d => d.id === status.device);
  const state = status.state === 'offline' ? t('离线') : status.state === 'locked'
    ? status.passwordEnabled ? t('请重新登录') : t('等待授权') :
    status.paused ? t('已暂停') : status.needsReview ? t('有变更需要确认，请重新预览。') :
    status.enabled ? t('自动同步已开启') : t('尚未开启同步');
  return <SettingsSection title={status.email} item="account-profile" desc={status.origin}
    side={<button type="button" className="btn" onClick={() => void run({ type: 'refresh' })}>{t('刷新')}</button>}>
    <SettingRow title={[device?.label, state].filter(Boolean).join(' · ')}
      desc={status.lastSync ? t('上次同步 {{time}}', { time: when(status.lastSync) }) : undefined} />
  </SettingsSection>;
}

function DesktopSync({ dirty }: { dirty: boolean }) {
  const { t } = useTranslation();
  const [epoch, reload] = useState(0);
  const initial = useAsyncQuery([epoch], () => window.api.accountSync.run({ type: 'status' }));
  const [result, setResult] = useState<AccountResult>();
  const [draft, setDraft] = useState<SyncSelection>();
  const [message, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const current = result ?? initial.data;
  const status = current?.status ?? initial.data?.status;
  const preview = current?.ok ? current.preview : undefined;
  const review = usePresenceValue(preview);
  const ordinary = usePresence(!preview);
  const top = useRef<HTMLDivElement>(null);
  const focusTop = useCallback(() => {
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const fail = t('无法连接账号服务，请重试。');
  const run: Run = async (action, success = '') => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true); notify('');
    try {
      const next = await window.api.accountSync.run(action);
      setResult(next.status ? next : { ...next, status: status! });
      if (next.ok) notify(action.type === 'passwordLogin'
        ? next.preview ? t('已登录。请确认两端的差异。') : next.status.enabled ? t('已恢复云端设置，自动同步已开启。') :
          t('已登录。请选择要同步的内容。')
        : success);
      if (next.status?.state === 'signedOut' || next.ok && action.type === 'apply') setDraft(undefined);
      if (action.type !== 'code' || !next.ok) focusTop();
      return next.ok;
    } catch {
      setResult({ ok: false, status, error: fail });
      focusTop();
      return false;
    } finally {
      setBusy(false); inFlight.current = false;
    }
  };
  if (initial.loading) return <BrandLoading>{t('正在检查账号…')}</BrandLoading>;
  if (!status) return <div role="alert" className="account-line">
    {current && !current.ok ? current.error : fail}
    <button type="button" className="btn" onClick={() => reload(x => x + 1)}>{t('重试')}</button>
  </div>;
  const controls: Controls = { status, dirty, run };
  const signedIn = status.state !== 'signedOut';
  const unlocked = status.state === 'ready' || status.state === 'empty';
  const error = current && !current.ok ? current.error : status.error;
  return <div className="account-sync" aria-busy={busy}>
    <div ref={top} tabIndex={-1} className="account-focal">
      {dirty && <p role="status" className="account-banner">{t('请先保存或撤销其他设置页的修改，再预览同步。')}</p>}
      {error ? <p role="alert" className="account-banner account-danger">{error}</p>
        : message && <p role="status" className="account-banner">{message}</p>}
      {busy && <BrandLoading>{t('正在处理…')}</BrandLoading>}
    </div>
    <fieldset className="account-controls" disabled={busy}>
      {ordinary.mounted && <div className="account-view mp-panel" {...ordinary.spread} ref={node => { if (node) node.inert = !!preview; }} aria-hidden={!!preview || undefined}>
        {!signedIn && <SignIn {...controls} clearNotice={() => { notify(''); setResult({ ok: true, status: { ...status, error: undefined } }); }} />}
        {signedIn && <Summary {...controls} />}
        {status.state === 'locked' && (status.passwordEnabled ? <p role="alert">{t('请退出后使用账号密码重新登录。')}</p> : <Unlock {...controls} />)}
        {unlocked && <Options {...controls} draft={draft} setDraft={setDraft} />}
        {status.state === 'ready' && <Devices {...controls} />}
        {signedIn && <AccountActions {...controls} />}
      </div>}
      {review.value && <div className="account-view mp-panel" {...review.presence.spread} ref={node => { if (node) node.inert = !preview; }} aria-hidden={!preview || undefined}>
        <Review {...controls} key={review.value.ticket} preview={review.value} cancel={() => {
          setResult({ ok: true, status }); focusTop();
        }} />
      </div>}
    </fieldset>
  </div>;
}

/** SettingsModal mounts only on the visible tab. Credentials and one-time codes are discarded on exit. */
export function AccountSyncPane({ dirty = false }: { dirty?: boolean }) {
  const { t } = useTranslation();
  return isWebGateway() ? <p className="settings-hint">{t('请在桌面工作台中管理账号与同步。')}</p> : <DesktopSync dirty={dirty} />;
}
