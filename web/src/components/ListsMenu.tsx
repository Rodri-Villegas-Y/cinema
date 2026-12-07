import { useEffect, useRef, useState } from 'react';
import type { UserList } from '../lib/api';

interface ListsMenuProps {
  lists: UserList[];
  /** The ids of the lists this movie currently belongs to (S3). */
  memberIds: number[];
  busy: boolean;
  /** `member` is the state the option is moving to. */
  onToggle: (list: UserList, member: boolean) => void;
}

/**
 * S3: the lists dropdown of the movie detail. A movie can be in several
 * lists, so every option is a checkbox and the panel stays open across
 * toggles — the same pointer-friendly in-page panel the genre dropdown uses
 * (native selects are awkward on a TV pointer).
 */
export function ListsMenu({
  lists,
  memberIds,
  busy,
  onToggle,
}: ListsMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const memberSet = new Set(memberIds);
  const chosen = lists.filter((list) => memberSet.has(list.id)).length;

  return (
    <div className="dropdown listmenu" ref={rootRef}>
      <button
        type="button"
        // L6: the trigger is a regular action button, like its neighbours.
        className="btn btn--ghost btn--xl listmenu__button"
        onClick={() => setOpen((on) => !on)}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={busy}
        title="Put this movie in one or more of your lists"
      >
        {chosen > 0
          ? `In ${chosen} list${chosen === 1 ? '' : 's'}`
          : 'Add to list'}
        <span className="dropdown__caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul className="dropdown__panel" role="menu" aria-label="Lists">
          {lists.map((list) => {
            const member = memberSet.has(list.id);
            return (
              <li key={list.id}>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={member}
                  className={`dropdown__option${
                    member ? ' dropdown__option--active' : ''
                  }`}
                  disabled={busy}
                  onClick={() => onToggle(list, !member)}
                >
                  {member ? '✓ ' : ''}
                  {list.name}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
