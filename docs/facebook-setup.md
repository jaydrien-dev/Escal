# Connecting a Facebook page (first customers)

The platform posts to one Facebook page, only after a person says "Do it" and only with sending switched on in Settings. The keys live in the host's `.env`, never in the database and never shown.

1. In Meta for Developers, create an app (type Business) and add the Facebook Login for Business / Pages API use case.
2. Give the app the permissions `pages_manage_posts`, `pages_read_engagement` and `pages_show_list` for the page you own.
3. Make a Page access token for that page (Graph API Explorer, then exchange it for a long-lived token). Do not use a user token or a token that can do more than post to this page.
4. Put the page's numeric id and the token in `.env`:
   ```
   META_PAGE_ID=<the page id>
   META_PAGE_ACCESS_TOKEN=<the page token>
   ```
5. Restart the server. Settings > Connection status now shows Facebook as connected.
6. Check it without posting anything: `LIVE_FB=1 node --env-file=.env node_modules/vitest/vitest.mjs run tests/facebook-live.test.ts` prints the page's name.

Meta's rules change; check their current documentation. Instagram, TikTok and Google Ads are later: each needs its own keys and, for ads, a person sets the spend (the platform never spends ad money).
