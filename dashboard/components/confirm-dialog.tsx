'use client';

import { useId, useState, type ReactNode } from 'react';
import { Modal } from './modal';
import { Button, inputClass } from './ui';

/**
 * Asks before a risky action. With `requireText`, the confirm button stays disabled until that
 * text is typed (production rollback: the channel's name).
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  requireText,
  danger = true,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  requireText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const inputId = useId();
  const ok = !requireText || typed.trim() === requireText;
  return (
    <Modal title={title} onClose={onClose}>
      <div className="leading-relaxed text-zinc-700">{children}</div>
      {requireText && (
        <div className="flex flex-col gap-2">
          <label htmlFor={inputId} className="font-medium">
            Type <span className="rounded bg-zinc-100 px-1.5 font-mono">{requireText}</span> to
            confirm
          </label>
          <input
            id={inputId}
            className={inputClass}
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2.5">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant={danger ? 'primary' : 'primary'}
          className={danger ? '!bg-red-700 hover:!bg-red-800 disabled:!bg-red-300' : ''}
          disabled={!ok}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
