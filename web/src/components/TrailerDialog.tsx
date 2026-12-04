import { useEffect, useRef } from 'react';

interface TrailerDialogProps {
  title: string;
  /** Already validated by `trailerEmbedUrl`. */
  embedUrl: string;
  onClose: () => void;
}

/**
 * S20: the movie's main trailer in a modal, IMDb style. The backdrop, Escape
 * and the close button all dismiss it; the close button takes the focus on
 * open so a TV remote (OK / Back) can leave without reaching into the iframe.
 */
export function TrailerDialog({ title, embedUrl, onClose }: TrailerDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className="dialog dialog--trailer"
        role="dialog"
        aria-modal="true"
        aria-label={`Trailer: ${title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="trailer__bar">
          <h2 className="dialog__title trailer__title">{title}</h2>
          <button
            ref={closeRef}
            type="button"
            className="btn btn--ghost"
            onClick={onClose}
          >
            ✕ Close
          </button>
        </div>
        <div className="trailer__frame">
          <iframe
            src={embedUrl}
            title={`Trailer: ${title}`}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      </div>
    </div>
  );
}
