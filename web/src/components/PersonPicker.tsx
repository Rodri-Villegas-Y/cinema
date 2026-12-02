import { useEffect, useRef, useState } from 'react';
import { api, type Person } from '../lib/api';

interface PersonPickerProps {
  /** `Actor / actress` or `Director`. */
  label: string;
  placeholder: string;
  selected: { id: number; name: string } | null;
  onSelect: (person: { id: number; name: string } | null) => void;
}

/** TMDB people search starts to be useful with two characters. */
const MIN_CHARS = 2;
/** The TV remote types slowly: wait before asking TMDB. */
const DEBOUNCE_MS = 250;

/**
 * Typeahead for the cast (S16) and director (S17) filters.
 *
 * The filter itself is the TMDB person **id**; the display name is only kept
 * so the URL and the chip remain readable. A native `<datalist>` popup is
 * drawn by the TV browser, so the list is rendered in-page with large targets
 * (same reasoning as `GenreDropdown`).
 */
export function PersonPicker({
  label,
  placeholder,
  selected,
  onSelect,
}: PersonPickerProps) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState(false);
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

  useEffect(() => {
    const query = term.trim();
    if (query.length < MIN_CHARS) {
      setResults(null);
      setFailed(false);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      api.searchPeople(query).then(
        (people) => {
          if (!alive) return;
          setResults(people.results);
          setFailed(false);
        },
        () => {
          if (!alive) return;
          setResults([]);
          setFailed(true);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [term]);

  const choose = (person: Person) => {
    onSelect({ id: person.id, name: person.name });
    setTerm('');
    setResults(null);
    setOpen(false);
  };

  const clear = () => {
    onSelect(null);
    setTerm('');
    setResults(null);
  };

  const typing = term.trim().length >= MIN_CHARS;
  const panelOpen = !selected && open && results !== null;

  return (
    <div className="picker" ref={rootRef}>
      <span className="field__label">{label}</span>
      {selected ? (
        <div className="picker__value">
          <span className="fchip fchip--inline">
            {selected.name || `#${selected.id}`}
            <button
              type="button"
              className="fchip__remove"
              onClick={clear}
              aria-label={`Remove ${label.toLowerCase()} filter`}
            >
              ×
            </button>
          </span>
        </div>
      ) : (
        <input
          className="field__input"
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder={placeholder}
          aria-label={label}
          role="combobox"
          aria-expanded={panelOpen}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
        />
      )}
      {panelOpen && results !== null && results.length > 0 && (
        <ul className="dropdown__panel" role="listbox">
          {results.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="dropdown__option"
                role="option"
                aria-selected={false}
                onClick={() => choose(person)}
              >
                <span>{person.name}</span>
                <span className="dropdown__hint">
                  {person.knownForDepartment}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!selected && typing && results !== null && results.length === 0 && (
        <span className="picker__note" role="status">
          {failed ? 'Search failed' : 'No matches'}
        </span>
      )}
    </div>
  );
}
