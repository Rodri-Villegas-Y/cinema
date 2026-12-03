import { useEffect, useRef, useState } from 'react';
import { synopsisOverflows } from '../lib/movie-details';

/**
 * The synopsis, collapsed to a few lines behind a "Show more" toggle (S15).
 *
 * The paragraph keeps the clamped styles whenever it is collapsed: a clamp
 * that cuts nothing looks like no clamp at all, so the toggle is what needs a
 * decision, not the styling. `scrollHeight` still reports the whole text of a
 * clamped box, which is how "is there more to read?" is measured — a synopsis
 * that fits therefore gets no button.
 */
export function Synopsis({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const boxRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    // Expanded shows everything, so a measurement then says nothing.
    if (expanded) return undefined;
    const box = boxRef.current;
    if (!box) return undefined;
    const measure = () => setOverflowing(synopsisOverflows(box));
    measure();
    // The window width decides how many lines a text needs.
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [text, expanded]);

  return (
    <div className="detail__synopsis">
      <p
        ref={boxRef}
        id="movie-synopsis"
        className={`detail__overview${
          expanded ? '' : ' detail__overview--clamped'
        }`}
      >
        {text}
      </p>
      {overflowing && (
        <button
          type="button"
          className="linkbtn"
          aria-controls="movie-synopsis"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
