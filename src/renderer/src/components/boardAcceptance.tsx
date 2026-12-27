import React, { useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { t } from '../../../shared/i18n';
import type { SessionMeta } from '../../../shared/types';
import type { DeliveryCheck, DeliveryJudgment } from '../../../shared/workerDelivery';
import { deliveryCandidateLine, type DeliveryPreviewResult } from '../../../shared/deliveryReview';
import { dimensionGateBadgeLabel, dimensionGateDetailText } from '../../../shared/dimensionGates';
import { AppConfirmDialog } from './AppConfirmDialog';
import { CustomSelect } from './CustomSelect';

type Preview = Extract<DeliveryPreviewResult, { ok: true }>;
type Review = { session: SessionMeta; force: boolean; preview?: Preview; error?: string; busy?: boolean };

export function checkReason(reason?: string): string | undefined {
  switch (reason) {
    case 'review-required': return;
    case 'closed-or-reserved': return t('本轮已结束或正在处理，请刷新后再试。');
    case 'host-pending': return t('宿主仍在保存或检查交付，请稍后再试。');
    case 'still-running': return t('会话仍在执行，请等待本轮结束。');
    case 'candidate-changed': case 'stale_delivery': return t('交付版本已变化或缺少合入候选，请重新预览。');
    case 'delivery-required': case 'completed-turn-required': case 'bound-handoff-required':
      return t('缺少本轮交付或完成回执。');
    case 'candidate-unavailable': return t('无法确定合入候选');
    case 'trusted-receipt-unavailable': return t('缺少可核实的回执');
    case 'file-missing': return t('缺少要求的文件');
    case 'literal-missing': return t('缺少要求的文字');
    case 'forbidden-literal': return t('发现禁止出现的文字');
    case 'handoff-required': case 'unbound-mail': case 'mail-unavailable': return t('无法核对本轮交付记录');
    case 'artifact-changed': case 'changed': return t('文件在检查期间发生变化');
    case 'source-unavailable': return t('无法核对当前要求的来源');
    case 'check-timeout': return t('交付检查超时，请稍后重新预览。');
    case 'unsupported-encoding': case 'unsupported-git-entry': return t('无法安全读取交付文件');
    case 'size-limit': return t('文件超出检查范围');
    case 'unsafe-path': case 'unsafe-file': case 'linked-path': case 'unavailable': case 'artifact-unavailable':
      return t('无法安全读取交付文件');
    default: return reason;
  }
}

function reviewError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
  if (/^(?:stale_delivery|stale_preview|preview_required|delivery_ref_required)\b/.test(message))
    return t('交付版本已变化或缺少合入候选，请重新预览。');
  if (message.startsWith('outcome_unknown')) return t('操作结果尚未确认，请先核对原会话和合入记录。');
  return checkReason(message.replace(/^evidence_missing:\s*/, '')) || t('验收失败，请重新核对交付。');
}

function evidenceLabel(id: string, { session, preview }: Review): string {
  const delivery = session.workerDelivery;
  const repo = preview?.candidate?.find(row => row.sourceCommit === id);
  const check = preview?.checks.find(row => row.fingerprint === id);
  const label = delivery?.turn?.messageId === id ? t('回合回复') :
    delivery?.mail?.messageId === id ? t('交付记录') :
    delivery?.request?.messageId === id ? t('合入请求') : repo?.name ?? check?.id;
  return label ? label + ' · ' + id : id;
}

function checkRows(preview: Preview): DeliveryCheck[] {
  const missing = preview.criteria?.filter(item => !preview.checks.some(row => row.id === item.id)) ?? [];
  return [...preview.checks, ...missing.map(({ id, required }) => ({ id, required, status: 'unchecked' as const }))];
}

function ReviewFields({ review, formId, submit }: {
  review: Review & { preview: Preview };
  formId: string;
  submit: (judgments: DeliveryJudgment[], note?: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { preview, session, force } = review;
  const checks = checkRows(preview);
  const options = [...new Set(preview.evidence)].map(id => ({ value: id, label: evidenceLabel(id, review) }));
  const prior = session.workerDelivery?.review === 'verified' ? preview.judgments : undefined;
  const [selected, setSelected] = useState(new Map<string, string>());
  const reason = (check: DeliveryCheck) => prior?.find(item => item.id === check.id && preview.evidence.includes(item.evidence));
  const evidence = (check: DeliveryCheck) => selected.get(check.id) ?? reason(check)?.evidence ?? options[0]?.value;
  const send = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    for (const input of form.querySelectorAll('textarea[required]')) {
      if (input instanceof HTMLTextAreaElement && !input.value.trim()) {
        input.setCustomValidity(t('请填写具体理由'));
        input.reportValidity();
        return;
      }
    }
    const data = new FormData(form);
    const judgments = checks.flatMap((check, index) => {
      const note = String(data.get('reason-' + index) ?? '').trim();
      return check.manual && note ? [{ id: check.id, reason: note, evidence: evidence(check) }] : [];
    });
    submit(judgments, force ? String(data.get('override')).trim() : undefined);
  };
  return (
    <form id={formId} className="delivery-review-form" onSubmit={send}
      onInput={event => { if (event.target instanceof HTMLTextAreaElement) event.target.setCustomValidity(''); }}>
      {preview.candidate?.length ? (
        <ul className="delivery-review-repos">
          {preview.candidate.map(repo => <li key={repo.repository}><code>{deliveryCandidateLine(repo)}</code></li>)}
        </ul>
      ) : null}
      {!checks.length && <p>{t('本轮没有逐项检查条件。')}</p>}
      {checks.map((check, index) => {
        const id = formId + '-' + index;
        const criterion = preview.criteria?.find(item => item.id === check.id);
        const status = check.manual ? t('人工判断') : check.status === 'pass' ? t('检查通过')
          : check.status === 'fail' ? t('检查未通过') : t('尚未核验');
        return (
          <fieldset key={check.id} disabled={review.busy}>
            <legend>{criterion?.description || check.id}</legend>
            <p data-state={check.manual ? 'manual' : check.status}>
              {[check.required ? t('必需项') : t('建议项'), status, checkReason(check.reason)].filter(Boolean).join(' · ')}
            </p>
            {check.manual && options.length > 0 && <>
              <label htmlFor={id + '-evidence'}>{t('判断依据')}</label>
              <CustomSelect id={id + '-evidence'} value={evidence(check)} options={options} menuClassName="delivery-review-evidence"
                onChange={value => setSelected(previous => new Map(previous).set(check.id, value))} />
              <label htmlFor={id}>{check.required ? t('通过理由（必填）') : t('通过理由（选填）')}</label>
              <textarea id={id} name={'reason-' + index} rows={2} maxLength={400} required={check.required}
                defaultValue={reason(check)?.reason} />
            </>}
          </fieldset>
        );
      })}
      {force && <div>
        <label htmlFor={formId + '-override'}>{t('跳过维度门的原因（必填）')}</label>
        <textarea id={formId + '-override'} name="override" required rows={2} maxLength={2000} disabled={review.busy} />
      </div>}
    </form>
  );
}

/** All confirmation data belongs to the menu snapshot. A late preview may
 * neither reopen a cancelled dialog nor replace a different request. */
export function useBoardAcceptance(onReject?: (session: SessionMeta) => void) {
  const { t } = useTranslation();
  const [review, setReview] = useState<Review>();
  const sending = useRef(false);
  const formId = useId();
  const requestAcceptance = useCallback(async (session: SessionMeta, force = false) => {
    if (sending.current) return;
    const request = { session, force };
    setReview(request);
    const deliveryRef = session.workerDelivery?.deliveryRef;
    if (!deliveryRef) return;
    try {
      const preview = await window.api.sessions.deliveryPreview({ sessionId: session.id, deliveryRef });
      if (!preview.ok) throw new Error(preview.error);
      if (preview.deliveryRef !== deliveryRef || preview.round !== session.workerDelivery?.round ||
          ((session.worktreePath || preview.candidate?.length) && (!preview.previewRef || !preview.candidate?.length))) {
        throw new Error(t('交付版本已变化或缺少合入候选，请重新预览。'));
      }
      setReview(current => current === request ? { ...request, preview } : current);
    } catch (error) {
      setReview(current => current === request ? { ...request, error: reviewError(error) } : current);
    }
  }, [t]);
  const { session, force, preview } = review ?? {};
  const deliveryRef = session?.workerDelivery?.deliveryRef;
  const loading = !!deliveryRef && !preview && !review?.error;
  const isolated = !!(session?.worktreePath && session.worktreeBranch);
  const blocked = review?.error || (preview && checkRows(preview).some(item => item.required && !item.manual && item.status !== 'pass')
    ? t('必需检查尚未全部通过，请核对后再验收。')
    : preview && !preview.evidence.length && preview.checks.some(item => item.manual && item.required)
      ? t('缺少可供人工判断的交付依据。')
      : preview?.canPass === false && !(force && preview.block === 'dimension-gate')
        ? checkReason(preview.block) || t('当前会话不满足验收条件。') : undefined);

  const submit = async (judgments: DeliveryJudgment[] = [], note?: string) => {
    if (!review || !session || sending.current || loading || blocked) return;
    sending.current = true;
    setReview({ ...review, busy: true });
    try {
      const result = await window.api.sessions.review({
        sessionId: session.id, decision: 'passed',
        ...(force ? { skipDimensionGate: true } : {}),
        ...(deliveryRef ? { deliveryRef } : {}),
        ...(preview?.previewRef ? { previewRef: preview.previewRef } : {}),
        ...(judgments.length ? { judgments } : {}),
        ...(note ? { note } : {})
      });
      if (!result?.ok) throw new Error(result?.error || result?.message || t('验收失败，请重新核对交付。'));
      setReview(undefined);
    } catch (error) {
      setReview({ ...review, error: reviewError(error) });
    } finally { sending.current = false; }
  };
  const title = force ? t('强制验收「{{name}}」', { name: session?.name }) : t('验收「{{name}}」', { name: session?.name });
  const detail = isolated
    ? t('合入隔离分支 {{branch}}，成功后安排归档。', { branch: session?.worktreeBranch })
    : t('记录验收结果并归档会话。');
  const gateDetail = force && session ? t(
    '维度门红灯：{{badge}}\n{{detail}}\n确认将跳过维度门按「验收通过」处理，并在验收账本留痕 dimension-gate-override。',
    { badge: dimensionGateBadgeLabel(session.dimensionGates), detail: dimensionGateDetailText(session.dimensionGates) }
  ) : '';
  const acceptanceDialog = <AppConfirmDialog
    open={!!review} className="delivery-review"
    title={preview ? title + ' · ' + t('第 {{round}} 轮交付', { round: preview.round }) : title}
    detail={[detail, gateDetail].filter(Boolean).join('\n')}
    alternate={onReject && session && !review?.busy && !loading && !review?.error ? {
      label: t('打回重做'), onClick: () => { setReview(undefined); onReject(session); }
    } : undefined}
    confirmLabel={force ? t('强制验收（跳过维度门）') : isolated ? t('验收并合入') : t('验收并归档')}
    danger={force} focusCancel containFocus busy={review?.busy} confirmDisabled={loading || !!blocked}
    formId={preview ? formId : undefined}
    content={<>
      {loading && <p>{t('正在核对交付版本…')}</p>}
      {review && preview && <ReviewFields key={preview.deliveryRef} review={{ ...review, preview }} formId={formId} submit={submit} />}
      {blocked && <p className="delivery-review-error" role="alert">{blocked}</p>}
    </>}
    onCancel={() => setReview(undefined)} onConfirm={() => void submit()}
  />;
  return { requestAcceptance, acceptanceDialog };
}
