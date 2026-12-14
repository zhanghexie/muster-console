import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { EXPERT_NAME_LIMIT, type ExpertFriendProfileInput, type ExpertFriendSummary } from '../../../shared/expertFriends';
import { getSubagentCharacter, SUBAGENT_CHARACTERS, type SubagentCharacterId } from '../../../shared/subagentCharacters';
import { AvatarPicker } from '../components/AvatarPicker';
import { usePresenceValue } from '../components/motion';
import { useNativeDialog } from '../hooks/useNativeDialog';
import { useScopedState } from '../hooks/useScopedState';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { subagentAvatarUrl } from '../subagentAvatars';

const avatarPresets = SUBAGENT_CHARACTERS.map(character => ({
  id: character.id, label: character.name, src: subagentAvatarUrl(character.id)
}));

export interface ExpertFriendEditorTarget {
  workspaceId: string;
  avatarId: SubagentCharacterId;
  expert?: ExpertFriendSummary;
}

export function ExpertFriendEditor({ target, onClose, onSaved, onDeleted }: {
  target: ExpertFriendEditorTarget | null;
  onClose: () => void;
  onSaved: (expert: ExpertFriendSummary) => void;
  onDeleted: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const { presence, value } = usePresenceValue(target);
  const dismiss = () => { if (!saving.current) onClose(); };
  // Release the native top layer for the shell's permanent-deletion confirmation.
  // Keep the form mounted so cancellation restores the unsaved draft.
  const [deleting, setDeleting] = useScopedState([target], false);
  useOverlayDismiss(!!target && !deleting, dismiss);
  useNativeDialog(dialog, presence.mounted && !deleting, !!target);

  const titleId = useId();
  // Keep the shell connected when the native close runs so it can restore focus.
  return createPortal(<dialog ref={dialog} className="modal mp-panel expert-profile-dialog" aria-labelledby={titleId}
    data-overlay-root {...presence.spread} onCancel={event => { event.preventDefault(); dismiss(); }}>
    {presence.mounted && value ? <ExpertProfileForm key={`${value.workspaceId}/${value.expert?.id ?? ''}`} target={value} live={!!target}
      titleId={titleId} saving={saving} onClose={dismiss} onSaved={onSaved} onDeleted={onDeleted} setDeleting={setDeleting} /> : null}
  </dialog>, document.body);
}

function ExpertProfileForm({ target, titleId, live, saving, onClose, onSaved, onDeleted, setDeleting }: {
  target: ExpertFriendEditorTarget;
  titleId: string;
  live: boolean;
  saving: { current: boolean };
  setDeleting: (value: boolean) => void;
  onClose: () => void;
  onSaved: (expert: ExpertFriendSummary) => void;
  onDeleted: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { workspaceId, expert } = target;
  const [name, setName] = useState(expert?.name ?? '');
  const [avatarId, setAvatarId] = useState(target.avatarId);
  const [instructions, setInstructions] = useState(expert?.instructions ?? '');
  const instructionsId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owner = useRequestOwner(live ? target : null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!live || saving.current) return;
    const input = { name: name.trim(), avatarId, instructions: instructions.trim() };
    if (!input.name) {
      setError(t('请填写专家名称。'));
      (event.currentTarget.elements.namedItem('name') as HTMLInputElement | null)?.focus();
      return;
    }
    await submit(input);
  }

  async function submit(input: ExpertFriendProfileInput | 'delete') {
    if (!live || saving.current) return;
    const request = owner.begin();
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (input === 'delete') {
        if (!expert) return;
        setDeleting(true);
        const deleted = await window.api.expertFriends.delete(workspaceId, expert.id);
        if (deleted && owner.isCurrent(request)) onDeleted(expert.id);
        return;
      }
      const result = expert
        ? await window.api.expertFriends.update(workspaceId, expert.id, input)
        : await window.api.expertFriends.create(workspaceId, input);
      if (owner.isCurrent(request)) onSaved(result);
    } catch (reason) {
      if (owner.isCurrent(request)) setError((reason instanceof Error ? reason.message : String(reason))
        .replace(/^Error invoking remote method '[^']+': Error: /, ''));
    } finally {
      saving.current = false;
      if (owner.isCurrent(request)) {
        setBusy(false);
        setDeleting(false);
      }
    }
  }

  return <form aria-labelledby={titleId} method="post" onSubmit={save} aria-busy={busy || undefined}>
    <h1 id={titleId}>{t(expert ? '编辑专家资料' : '新建专家')}</h1>
    <label className="create-ws-field">
      {t('名称')}
      <input name="name" autoFocus required maxLength={EXPERT_NAME_LIMIT} value={name} disabled={busy}
        onChange={event => { setName(event.target.value); setError(''); }} />
    </label>
    <div className="create-ws-field">
      <label htmlFor={instructionsId}>{t('专家设定')}</label>
      <textarea id={instructionsId} name="instructions" rows={4} value={instructions} disabled={busy}
        aria-describedby={`${instructionsId}-help`}
        onChange={event => { setInstructions(event.target.value); setError(''); }} />
      <span id={`${instructionsId}-help`}>{t('选填。Muster Core 会将这段设定加入该专家的系统提示词。')}</span>
    </div>
    <fieldset disabled={busy}>
      <legend>{t('头像')}</legend>
      <AvatarPicker value={subagentAvatarUrl(avatarId)} selectedImagePreset={avatarId} imagePresets={avatarPresets}
        onPickImagePreset={id => { setAvatarId(getSubagentCharacter(id)!.id); setError(''); }} allowEmoji={false} embedded />
    </fieldset>
    {error ? <p className="expert-profile-error" role="alert">{error}</p> : null}
    <div className="modal-actions">
      {expert && <button type="button" className="btn danger expert-profile-delete" disabled={busy}
        onClick={() => submit('delete')}>{t('删除专家')}</button>}
      <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('取消')}</button>
      <button type="submit" className="btn primary" disabled={busy}>
        {busy ? t(expert ? '保存中…' : '创建中…') : t(expert ? '保存' : '创建')}
      </button>
    </div>
  </form>;
}
