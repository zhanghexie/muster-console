import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NativeConfigIntent } from '../../../../shared/nativeSessionConfig';
import type { WorkerRoutingMember, WorkerRoutingScope } from '../../../../shared/workerRouting';
import { WORKER_CODEX_PERMISSION_PROFILES } from '../../../../shared/workerRouting';
import { AnimatedDetails } from '../AnimatedDetails';
import { IconShield } from '../icons';
import { MOTION, usePresence } from '../motion';
import { NativeConfigLaunchFieldsView, useNativeConfigLaunchState } from '../NativeSessionConfig';

const allowedValues = { permissions: WORKER_CODEX_PERMISSION_PROFILES };

export function WorkerRoutingCrossHarness({ member, scope, active, disabled, onChange }: {
  member: WorkerRoutingMember;
  scope: WorkerRoutingScope;
  active: boolean;
  disabled: boolean;
  onChange: (authorization: WorkerRoutingMember['crossHarness']) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<NativeConfigIntent>();
  const [expanded, setExpanded] = useState(false);
  const open = active && expanded;
  const presence = usePresence(open, MOTION.exitMs);
  const authorization = member.crossHarness;
  const selection = editing ?? authorization?.nativeConfig;
  const target = { runtimeId: member.config.runtimeId, presetId: member.config.acpPresetId, source: scope };
  const native = useNativeConfigLaunchState({ target, selection, permissionsOnly: true, allowedValues, active: active && presence.mounted });
  const ready = native.selectionReady;
  const label = t('允许运行中跨 Harness，使用此候选选定的原生权限');
  return <AnimatedDetails className="worker-routing-cross-harness" open={open} onToggle={setExpanded}
    summary={<><IconShield size={14} /><span>{t('跨 Harness 权限')}</span></>}>
    <div className="worker-routing-cross-harness-body" aria-hidden={!open || undefined} ref={node => { if (node) node.inert = !open; }}>
      {active ? <>
      <p className="settings-hint">{t('切换将使用此候选的原生权限，审批方式和文件访问范围可能与当前 Harness 不同。')}</p>
      <p className="settings-hint">{t('授权仅适用于当前工作区和所选源文件夹。')}</p>
      <NativeConfigLaunchFieldsView permissionsOnly allowedValues={allowedValues} menuEnabled={open}
        target={target} state={native} selection={selection} disabled={disabled} onChange={next => {
          if (disabled || !open) return;
          setEditing(next);
          if (authorization) onChange(undefined);
        }} />
      <label className="worker-routing-cross-harness-option">
        <input type="checkbox" checked={!!authorization} disabled={disabled || (!authorization && (!ready || !selection))}
          onChange={event => {
            if (!event.target.checked) {
              setEditing(selection);
              onChange(undefined);
            } else if (ready && selection) {
              setEditing(undefined);
              onChange({ nativeConfig: selection });
            }
          }} />
        <span>{label}</span>
      </label>
      {!ready && !authorization ? <p className="settings-hint">{t('逐项选择此候选的原生权限后即可授权。')}</p> : null}
      </> : null}
    </div>
  </AnimatedDetails>;
}
