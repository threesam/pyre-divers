# pyre divers

Landing page for the Pyre Divers podcast — live, unpolished conversations with
the trailblazers making asymmetric bets. Two builders, one fire. Recorded on
StreamYard; new dives every Wednesday.

SvelteKit (adapter-vercel), no runtime dependencies. The page is a canvas
whirlpool of thousands of tiny hand-drawn stick figures riding a log-spiral
current into a dark drain, over a three-point ember gradient (`src/lib/page-fx.js`
— WebGL draws the core instanced per frame, sized to the device; the Canvas2D
fallback bakes a small center pile; honors `prefers-reduced-motion`). Arriving
from threesam.com with
`?dive` opens on the garden's marigold so the hand-off reads as one scene.

Beyond the page:

- **Signup** — the homepage and episode forms post to `/subscribe`. Only the
  server adds addresses to the private Pyre Divers list in Listmonk.
- **/feed.xml** — RSS with iTunes/Google Play namespaces (`src/routes/feed.xml/+server.ts`),
  episodes from `content/episodes/*.json` (read in `src/lib/server/queries.ts`).
- **/episodes/[slug]** — per-episode pages: audio player, listen links, and the
  full diarized transcript. Built from the episode files at prerender, like the feed and
  `/sitemap.xml`; an episode shows once its `publishedAt` has passed, and
  `PREVIEW_DRAFTS=1` includes future and undated ones in a local build.
- **AEO/SEO** — PodcastSeries + WebSite JSON-LD on the page; `/llms.txt` and
  `/sitemap.xml` (prerendered routes), `static/robots.txt`, OG art in `static/`.
- **Social kit** — launch assets (StreamYard overlay, banners for YT/FB/IG/X/
  LinkedIn) in `assets/social/` — deliberately NOT under `static/`, since nothing
  serves them and `static/` is uploaded to the CDN on every deploy. Grab them
  from the repo when setting a channel up. The served art (`og.jpg`,
  `og-square.jpg`, `podcast-cover-3000.jpg`) lives in `static/` and is captured
  from the live splash; see the header comment in `src/routes/feed.xml`.

## Signup analytics

In Umami, follow **seat-started → seat-valid-submit → seat-joined**. Compare
distinct visits, split by `from` (`home` or `episode`). A start is the first
email edit per mounted form. A valid submit passes the same address checks as
the server and starts a request. `seat-joined` means the endpoint accepted it.
Count new list members separately because a subscriber can submit again.

Check `seat-invalid` separately. It records the field (`email`) and reason
(`required`, `format` or `length`). A visitor can correct the address and
continue. `seat-failed` means the request failed. No event includes the address.
Submitting an empty form can record a validation error without a start.

## Commands

npm (not pnpm here): `npm run dev` · `npm run build` / `npm run preview` ·
`npm run check` (sync + lint + svelte-check) · `npm test` (node --test) ·
`npm run format`.

Every commit leaves `npm run check && npm test && npm run build` green.
