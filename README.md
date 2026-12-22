# kameronyork.com

A static site hosted by GitHub Pages. Edit the served HTML, CSS, and JavaScript directly. No build step, RStudio, or paid hosting is required.

- Edit page content in `index.html`, `blog/`, `parables/`, or `projects/`. Press `.` in the GitHub repository to open the web editor.
- Edit the shared menu in `assets/js/site-shell.js` and the mobile header rules in `assets/css/site-shell.css`. Leave the static Home link in each page so it works without JavaScript.
- Edit the labeled share block directly in each page’s `<head>`. Keep Open Graph, X, and canonical URLs absolute. Final graphs for archived movie drafts are in `assets/img/draft-previews/`. The active Wise Family 2026 v3 draft intentionally uses the popcorn image.
- The parable verse lists are page assets; the shared scripture table lives in `assets/js/gospel-buddy-table.js`. Conference widgets and extracted resources are in `assets/static/`.
- The live [résumé](https://kameronyork.com/resume/) is published separately from [kameronyork/resume](https://github.com/kameronyork/resume), from its `docs/` folder.
- Movie data is produced by `.github/workflows/fetch_boxoffice_data.yml`; do not replace it with a test snapshot. The Secret Santa app and its data are independent of the shared layout.
- Legacy include URLs are retained for compatibility; published pages no longer use them. The former R Markdown page sources and knit script are available in Git history.

For local testing, run `python3 -m http.server` from the repository root. Review mobile navigation, links, and interactive pages before pushing to `main`, the GitHub Pages source.

## Live Movie Draft app

The static app lives at [projects/movie-draft/app/](projects/movie-draft/app/) and is published at **https://kameronyork.com/projects/movie-draft/app/**. It needs no RMarkdown knitting or application build. Run `projects\movie-draft\app\host\Start.cmd` on your Windows computer to host an event and generate its invite link. Keep that computer online during the draft.

See the [app README](projects/movie-draft/app/README.md) for hosting and development, and [scripts/README.md](scripts/README.md) for the shared runtime and tunnel tools. Private event data, caches, and dependencies are Git-ignored.
