Prоxyfox loader kit

Upload ALL of these files to the same folder on any website (GitHub Pages, Netlify, Cloudflare
Pages, Vercel, surge.sh, your own server). Then open loader.html (or loader.svg) from there.

  loader.html, loader.svg  the loader (either one works; you can rename it, for example index.html)
  loader-sw.js             gives Prоxyfox real threads (multi-threaded, faster). Keep it next to the
                           loader. Without it, Prоxyfox still works, but single-threaded.
  _headers                 for Netlify and Cloudflare Pages: sends the same headers directly
  vercel.json              for Vercel: the same

Multi-threading needs two headers on the page (Cross-Origin-Opener-Policy and
Cross-Origin-Embedder-Policy). loader-sw.js adds them on any https website: the first visit reloads
the page once to turn them on. _headers and vercel.json send them from the host itself.

A loader opened as a file from your computer (file://) is always single-threaded: browsers only
allow threads on a website.
