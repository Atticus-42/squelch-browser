// Which addresses the command bar shows by their site only while viewing details are hidden. A film that is
// finished or forgotten in the meantime leaves the list of unfinished films, but its tab or bookmark still
// has its name, so once covered it stays covered until the details are shown again. Kept in memory only.
export function createHiddenFilms() {
  const covered = new Set();
  return (hidden, films) => {
    if (!hidden) covered.clear();
    else for (const film of films()) covered.add(film.url);
    return [...covered];
  };
}
