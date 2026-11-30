import { useState } from 'react';

/**
 * On-screen keyboard.
 *
 * The TV remote cannot type: it only moves a pointer and clicks. Clicking a
 * text field *may* open the TV's own keyboard, but that is not guaranteed, so
 * the login screen carries this keypad. Hardware keyboards keep working on
 * the input itself (progressive enhancement).
 */

type LayoutName = 'abc' | 'digits' | 'symbols';

interface Layout {
  label: string;
  rows: string[];
}

const LAYOUTS: Record<LayoutName, Layout> = {
  abc: {
    label: 'abc',
    rows: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  },
  digits: {
    label: '123',
    rows: ['1234567890', '-_.@#$%&*'],
  },
  symbols: {
    label: '!@#',
    rows: ['!?¡¿/\\()[]{}', '+=:;,<>"\'`~|'],
  },
};

const LAYOUT_ORDER: LayoutName[] = ['abc', 'digits', 'symbols'];

interface OnScreenKeyboardProps {
  onChar: (char: string) => void;
  onBackspace: () => void;
  onClear: () => void;
}

export function OnScreenKeyboard({
  onChar,
  onBackspace,
  onClear,
}: OnScreenKeyboardProps) {
  const [layout, setLayout] = useState<LayoutName>('abc');
  const [shift, setShift] = useState(false);

  const press = (char: string) => {
    onChar(shift && layout === 'abc' ? char.toUpperCase() : char);
  };

  return (
    <div className="keypad" aria-label="On-screen keyboard">
      {LAYOUTS[layout].rows.map((row) => (
        <div className="keypad__row" key={row}>
          {row.split('').map((char) => (
            <button
              type="button"
              className="keypad__key"
              key={char}
              onClick={() => press(char)}
            >
              {shift && layout === 'abc' ? char.toUpperCase() : char}
            </button>
          ))}
        </div>
      ))}
      <div className="keypad__row">
        <button
          type="button"
          className={`keypad__key keypad__key--wide${
            shift ? ' keypad__key--on' : ''
          }`}
          onClick={() => setShift((on) => !on)}
          aria-pressed={shift}
        >
          Shift
        </button>
        {LAYOUT_ORDER.map((name) => (
          <button
            type="button"
            className={`keypad__key keypad__key--wide${
              layout === name ? ' keypad__key--on' : ''
            }`}
            key={name}
            onClick={() => setLayout(name)}
            aria-pressed={layout === name}
          >
            {LAYOUTS[name].label}
          </button>
        ))}
        <button
          type="button"
          className="keypad__key keypad__key--wide"
          onClick={onBackspace}
        >
          Delete
        </button>
        <button
          type="button"
          className="keypad__key keypad__key--wide"
          onClick={onClear}
        >
          Clear
        </button>
      </div>
    </div>
  );
}
