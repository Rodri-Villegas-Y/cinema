import { THEMES, type ThemeId } from '../lib/themes';

interface ThemeCardsProps {
  /** The theme applied right now. */
  value: ThemeId;
  onChange: (theme: ThemeId) => void;
  /** True while the choice is being saved (the cards stay visible). */
  busy?: boolean;
}

/**
 * The Appearance radio group (T10, S1), per the approved
 * `design/cinema-themes/06-settings-appearance.html`: one card per registered
 * theme, each with a live preview of that theme's artwork. Native radio inputs
 * inside `<label>`s give pointer and keyboard behaviour for free (arrow keys
 * move the selection, `Space` picks), and the group is a real `<fieldset>` with
 * a legend, so it is never just a row of pictures.
 */
export function ThemeCards({ value, onChange, busy = false }: ThemeCardsProps) {
  return (
    <fieldset className="themes" disabled={busy}>
      <legend className="themes__legend">Theme</legend>
      {THEMES.map((theme) => {
        const selected = theme.id === value;
        return (
          <label
            key={theme.id}
            className={`tcard${selected ? ' tcard--selected' : ''}`}
          >
            <span
              className={`tcard__mini tcard__mini--${theme.id}`}
              aria-hidden="true"
            />
            <input
              className="tcard__input"
              type="radio"
              name="ui-theme"
              value={theme.id}
              checked={selected}
              onChange={() => onChange(theme.id)}
            />
            <span className="tcard__body">
              <span>
                <span className="tcard__name">{theme.label}</span>
                <span className="tcard__desc">{theme.description}</span>
              </span>
              <span className="tcard__radio" aria-hidden="true" />
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
