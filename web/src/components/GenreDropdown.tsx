import { useEffect, useRef, useState } from 'react';
import type { Genre } from '../lib/api';

interface GenreDropdownProps {
  genres: Genre[];
  selected: number | null;
  onSelect: (genreId: number | null) => void;
}

/**
 * Pointer-friendly dropdown. A native `<select>` popup is drawn by the TV
 * browser and is awkward to hit with a remote cursor, so the list is rendered
 * in-page with large targets.
 */
export function GenreDropdown({
  genres,
  selected,
  onSelect,
}: GenreDropdownProps) {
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

  const current = genres.find((genre) => genre.id === selected);

  const choose = (genreId: number | null) => {
    onSelect(genreId);
    setOpen(false);
  };

  return (
    <div className="dropdown" ref={rootRef}>
      <span className="field__label">Genre</span>
      <button
        type="button"
        className="dropdown__button"
        onClick={() => setOpen((on) => !on)}
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        {current ? current.name : 'All genres'}
        <span className="dropdown__caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul className="dropdown__panel" role="listbox">
          <li>
            <button
              type="button"
              className={`dropdown__option${
                selected === null ? ' dropdown__option--active' : ''
              }`}
              role="option"
              aria-selected={selected === null}
              onClick={() => choose(null)}
            >
              All genres
            </button>
          </li>
          {genres.map((genre) => (
            <li key={genre.id}>
              <button
                type="button"
                className={`dropdown__option${
                  genre.id === selected ? ' dropdown__option--active' : ''
                }`}
                role="option"
                aria-selected={genre.id === selected}
                onClick={() => choose(genre.id)}
              >
                {genre.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
