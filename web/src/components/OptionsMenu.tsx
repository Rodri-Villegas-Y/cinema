import { useEffect, useRef, useState } from 'react';

export interface OptionItem {
  id: string;
  label: string;
  title?: string;
  disabled?: boolean;
  /** `aria-pressed`-like state for a toggle (watched). */
  pressed?: boolean;
  onSelect: () => void;
}

/**
 * The "+ Options" menu of the movie detail: every secondary action in one
 * panel, so the action row stays at five buttons. Same in-page panel as the
 * lists and genre dropdowns (outside click and Escape close it); a phone
 * shows it as a bottom sheet (styles.css, phone block).
 */
export function OptionsMenu({ items }: { items: OptionItem[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (ev: Event) => {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div className="dropdown optmenu" ref={rootRef}>
      <button
        type="button"
        className="btn btn--ghost btn--xl optmenu__button"
        onClick={() => setOpen((on) => !on)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="More actions for this movie"
      >
        + Options
      </button>
      {open && (
        <ul className="dropdown__panel" role="menu" aria-label="Options">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                role={
                  item.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'
                }
                aria-checked={item.pressed}
                className={`dropdown__option${
                  item.pressed ? ' dropdown__option--active' : ''
                }`}
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
