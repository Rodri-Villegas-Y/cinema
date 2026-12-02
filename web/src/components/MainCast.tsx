import type { CastMember } from '../lib/api';
import { profileUrl } from '../lib/images';
import { castInitials, movieCastHref, topCast } from '../lib/movie-details';
import { navigate } from '../lib/use-route';

/**
 * "Main cast" (S14): the top billed people, lead first, each one a large
 * button that opens Browse filtered by that person (`/browse?cast=id:name`,
 * S16). It is a button and not a link because the TV remote only clicks, and
 * the app never reloads a page.
 *
 * The photo is optional (TMDB has none for many actors): the initials stand
 * in for it, so the row keeps its shape.
 */
export function MainCast({ cast }: { cast: readonly CastMember[] }) {
  const people = topCast(cast);
  if (people.length === 0) return null;

  return (
    <section className="cast" aria-labelledby="cast-heading">
      <h2 className="cast__heading" id="cast-heading">
        Main cast
      </h2>
      <div className="cast__row">
        {people.map((member) => {
          const photo = profileUrl(member.profilePath);
          return (
            <button
              key={member.id}
              type="button"
              className="cast__person"
              title={`Browse movies with ${member.name}`}
              onClick={() => navigate(movieCastHref(member))}
            >
              <span className="cast__avatar">
                {photo ? (
                  <img src={photo} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="cast__initials" aria-hidden="true">
                    {castInitials(member.name)}
                  </span>
                )}
              </span>
              <span className="cast__name">{member.name}</span>
              {member.character !== '' && (
                <span className="cast__role">{member.character}</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
