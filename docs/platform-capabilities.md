# Official Platform Capability Matrix

Research date: **2026-08-15**  
Policy: production integrations use only official, provider-approved APIs. No browser
automation, private endpoint reverse engineering, cookie reuse or scraping is an
acceptable fallback.

This document is the central technical truth for platform integration decisions.
Platform programs change frequently, so every release that changes an adapter must
revalidate its referenced documentation, app-review status, granted scopes and live
quota headers.

## Legend and semantics

- ✅ officially supported for the relevant account/content type;
- 🟨 officially supported with material restrictions, review, plan, role or semantic
  differences;
- ❌ no suitable official API for Social MAN's intended commercial use;
- `Likes` distinguishes readable counts from like/reaction write actions in the
  detailed table;
- `Löschen` means deleting a comment/reply where possible, not merely deleting the
  connected user's own post;
- platform scheduling is not required: Social MAN can schedule an internal job and
  call an immediate publishing endpoint at the due time.

## Summary

| Platform | Login | Video upload | Shorts/Reels | Images | Read comments | Reply | Delete | Hide | Likes | Analytics | Webhooks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TikTok | ✅ | 🟨 | ✅ native video | ✅ | ❌ | ❌ | ❌ | ❌ | 🟨 counts | 🟨 public stats | 🟨 lifecycle only |
| YouTube | ✅ | ✅ | 🟨 classified by YouTube | ❌ | ✅ | ✅ | 🟨 moderate/reject | 🟨 moderation states | 🟨 counts/ratings | ✅ | 🟨 video changes only |
| Instagram | 🟨 professional | ✅ | ✅ Reels | ✅ | ✅ | ✅ | ✅ | ✅ | 🟨 counts | ✅ | ✅ comments/events |
| Facebook | 🟨 Pages | ✅ | ✅ Reels | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ reactions | ✅ Page insights | ✅ Page events |
| Threads | ✅ | ✅ | ❌ | ✅ | ✅ replies | ✅ | 🟨 own content | ✅ replies | 🟨 counts | ✅ | ❌ documented ingestion webhook |
| X | ✅ | ✅ | ❌ | ✅ | 🟨 replies/search | ✅ | 🟨 own replies/posts | ✅ replies | ✅ | 🟨 own-post metrics | 🟨 paid/access-dependent |
| Bluesky | ✅ | ✅ | ❌ | ✅ | ✅ replies | ✅ | 🟨 own records | ❌ global hide | ✅ | 🟨 public metrics | 🟨 stream, not webhook |
| LinkedIn | ✅ | ✅ | ❌ | ✅ | 🟨 approved products | ✅ | ✅ managed comments | ❌ | ✅ reactions | 🟨 organizations | 🟨 organization events |
| Twitch | ✅ | ❌ VOD upload | ❌ | ❌ | 🟨 live chat only | ✅ chat | ✅ chat moderation | ❌ | ❌ | 🟨 stream/video basics | ✅ EventSub |

## Detailed requirements

| Platform | Required APIs and representative scopes | Approval, account and verification | Quotas, limits and known restrictions |
| --- | --- | --- | --- |
| TikTok | Login Kit; Display API (`user.info.basic`, `video.list`, optional `user.info.stats`); Content Posting API (`video.publish` or `video.upload`) | Extra scopes need pre-approval. Direct Post needs audit for public visibility. URL-pull domains must be verified. | Access token 24 h, refresh token 365 d and may rotate. Unaudited clients are private/`SELF_ONLY`, limited to up to five users in 24 h. Direct-post creator caps vary, typically around 15 posts/day across clients. Display endpoints document 600 requests/minute; upload-init documents 6/minute/token and at most five pending shares/24 h. No commercial Creator API for arbitrary comment read/moderation; Research API is not a product workaround. |
| YouTube | YouTube Data API (`youtube.upload`/`youtube`, `youtube.force-ssl`, read scopes); YouTube Analytics API (`yt-analytics.readonly` plus required YouTube read scope) | Google OAuth consent verification may be required for sensitive scopes. Uploads from unverified API projects are private until an audit. YouTube service accounts are unsupported. | Current granular default includes a 100 uploads/day Video Upload bucket; most Data API calls use the 10,000-unit general quota and search has its own bucket. Comment writes/moderation commonly cost 50 units. A Short is a qualifying square/vertical video classified by YouTube, not a distinct upload API. Push notifications cover channel video additions/metadata changes, not comments. API data retention/refetch policy applies. |
| Instagram | Instagram API with Instagram Login: `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_insights`; alternatively Facebook Login with Page-related permissions | Business or Creator account. Facebook Login flow also requires a linked Facebook Page. Standard Access serves accounts owned/managed by app roles; external SaaS use needs App Review/Advanced Access and normally Business Verification. Stories via the Facebook-login surface are Business-account restricted. | Publish media through containers; validate container state and 24 h expiry. API-published content has an account publishing limit exposed by the API (Meta documents a rolling 24 h limit; read it at runtime). Reels accept provider-specific formats/durations. Insights have account-size, media-age and time-range gaps; empty data is not zero. Prefer comment webhooks and consume dynamic usage headers. |
| Facebook | Pages API, Video/Reels API, Graph Webhooks, Page Insights; typical scopes include `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_posts`, `pages_manage_engagement`, `pages_manage_metadata`, `read_insights` as required | Page access token plus suitable Page task/role. Personal-profile publishing is not available. Third-party customer use requires the corresponding App Review/Advanced Access and commonly Business Verification. | Limits are business-use-case and endpoint dependent. Persist `X-App-Usage`, `X-Page-Usage` and `X-Business-Use-Case-Usage`; do not encode one global number. Reels and normal videos have different media requirements. Webhook subscription and signature verification are mandatory for event-driven sync. |
| Threads | Threads API (`threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, `threads_manage_insights`, `threads_delete` where granted) | Meta app with the Threads use case; review/access-mode requirements apply for external users. User grants can be narrower than requested scopes. | Text, image, video and carousel publishing are official. Containers expire if not published. The quota endpoint exposes live per-account publishing/reply/deletion usage (official examples show separate rolling 24 h limits). Reply read, reply creation and hide/unhide are supported; deleting someone else's reply is not equivalent to hiding it. No current official Threads reply-ingestion webhook was found, so use cursor polling with conservative backoff. |
| X | X API v2, OAuth 2.0 Authorization Code + PKCE; scopes such as `tweet.read`, `tweet.write`, `users.read`, `offline.access`, `media.write`, `tweet.moderate.write`, `like.read`, `like.write` | Developer project/app and prepaid access. Product availability and spend caps apply; enterprise is required for selected high-volume capabilities. | Pay-per-use pricing and monthly read caps are independent of endpoint rate windows. Example documented windows include 100 post creates/user/15 min and 10,000/app/24 h, but headers and current docs are authoritative. Replies are posts sharing a conversation ID, so inbox completeness depends on search/stream access. Own-post private/organic/promoted metrics have time limits. |
| Bluesky | AT Protocol repository/lexicon APIs; OAuth 2.1 profile with PKCE, PAR and DPoP; `app.bsky.feed.*`, `app.bsky.notification.*`, blob upload | No centralized business account or conventional app review, but clients must publish OAuth metadata, resolve user DIDs/PDS hosts and comply with provider/developer guidelines. Bluesky-hosted video upload requires verified email. | Limits can differ by PDS. Bluesky documents 5,000 write points/hour and 35,000/day per DID; create/update/delete cost 3/2/1. PDS request example: 3,000/5 min/IP. Image blobs are max 2 MB in the posting guide; PDS blob hard cap is 50 MB. Firehose/Jetstream are streams, not signed per-tenant webhooks; federation requires idempotent cursoring. Only the author's own records can be deleted. |
| LinkedIn | Posts API, Comments API, Social Actions/Reactions, Organization Social Action Notifications, Organization Share Statistics; open `w_member_social`; restricted member-read/feed and organization permissions as applicable | Personal posting is available through an open product, but member reads are restricted. Organization/community management requires product access, legal organization information, company-page verification and app review; the user needs the relevant organization role. Monthly API version headers are mandatory. | Development tier documents 500 app calls/day and 100/member/day, no batch get, no social-action webhooks and up to 12 months of data. Standard tier requires vetting and a successful screencast review. Endpoint member/app limits reset at midnight UTC and are returned in headers. Organization analytics are not equivalent to personal analytics. No hide-comment endpoint. |
| Twitch | OAuth 2.0; Helix API; EventSub; Send Chat Message; scopes such as `user:read:chat`, `user:write:chat`, bot scopes and moderator scopes | Registered Twitch app; broadcaster/moderator authorization for moderation. Tokens must be validated server-side. EventSub transport determines app/user token requirements. | Twitch has live RTMP ingest, not a general API for uploading a prepared VOD/social video. The Inbox can normalize live chat messages, not nonexistent VOD comments. EventSub is at-least-once and messages must be deduplicated; webhook timestamps/signatures protect against replay. Helix uses endpoint/token buckets and rate-limit headers; chat sending has additional limits. Public APIs expose only limited creator analytics. |

## Capability decisions by workflow

### Publishing

- **MVP priority:** Mock → YouTube → Instagram/Facebook. This covers the end-to-end
  design while keeping the first external review effort bounded.
- TikTok remains an early adapter for OAuth, account/display data and audited Content
  Posting, but cannot satisfy the unified comment moderation promise for ordinary
  commercial clients.
- Threads can follow the Meta credential/app-review work, but needs polling for reply
  synchronization until an official suitable webhook exists.
- X is technically broad but incurs per-use cost and spend controls from the first
  request; it is not an economical default MVP dependency.
- Twitch is modeled as a live-channel adapter, never as a generic post uploader.

### Unified inbox and moderation

The adapter contract exposes individual operations (`comments.read`, `reply.create`,
`comment.delete`, `comment.hide`, `reaction.write`, and so on). A generic
`comments: true` flag is unsafe. The UI calculates **effective capabilities** as:

```text
adapter support
∩ currently granted OAuth scopes
∩ account type and roles
∩ app review/product tier
∩ workspace feature flags and moderation policy
∩ current platform/rate-limit health
```

Consequences:

- TikTok comments are visibly unavailable, not silently scraped.
- YouTube `rejected`/`heldForReview` are modeled as moderation states, not falsely
  presented as Instagram-style hide/unhide.
- Bluesky deletion applies only to records owned by the connected identity; moderation
  uses report/block/mute/thread controls when implemented.
- Twitch chat is stored with a live-chat subtype and retention policy, rather than
  mislabelled as a durable post comment.

## Official sources

### TikTok

- [Login Kit](https://developers.tiktok.com/doc/login-kit-overview)
- [OAuth user access token management](https://developers.tiktok.com/doc/oauth-user-access-token-management)
- [Content Posting API getting started](https://developers.tiktok.com/doc/content-posting-api-get-started)
- [Content sharing guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines/)
- [Upload video endpoint](https://developers.tiktok.com/doc/content-posting-api-reference-upload-video/)
- [Display API overview](https://developers.tiktok.com/doc/display-api-overview/)
- [Scopes](https://developers.tiktok.com/doc/tiktok-api-scopes)
- [Rate limits](https://developers.tiktok.com/doc/tiktok-api-v2-rate-limit/)
- [Webhook events](https://developers.tiktok.com/doc/webhooks-events/)
- [Research API FAQ](https://developers.tiktok.com/doc/research-api-faq)

### YouTube

- [YouTube Data API overview and quota](https://developers.google.com/youtube/v3/getting-started)
- [Videos: insert](https://developers.google.com/youtube/v3/docs/videos/insert)
- [Comments implementation guide](https://developers.google.com/youtube/v3/guides/implementation/comments)
- [Comments: setModerationStatus](https://developers.google.com/youtube/v3/docs/comments/setModerationStatus)
- [YouTube Analytics query](https://developers.google.com/youtube/analytics/reference/reports/query)
- [Push notifications](https://developers.google.com/youtube/v3/guides/push_notifications)
- [Shorts upload classification](https://support.google.com/youtube/answer/15424877)
- [OAuth for server-side apps](https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps)

### Meta: Instagram, Facebook and Threads

- [Official Instagram API workspace](https://www.postman.com/meta/instagram/overview)
- [Instagram API documentation](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api)
- [Instagram Reels publishing](https://www.postman.com/meta/instagram/folder/y6xustx/reels-publishing)
- [Facebook Pages API posts](https://developers.facebook.com/docs/pages-api/posts/)
- [Facebook Reels publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing/)
- [Webhooks for Pages](https://developers.facebook.com/docs/pages-api/webhooks-for-pages/)
- [Page Insights](https://developers.facebook.com/docs/graph-api/reference/page/insights/)
- [Official Threads API workspace](https://www.postman.com/meta/threads/overview)
- [Threads API collection](https://www.postman.com/meta/threads/collection/dht3nzz/threads-api)
- [Threads reply management](https://www.postman.com/meta/threads/folder/34203612-1cc7918f-d63d-45fd-bdaa-e8855d0338cb)

### X

- [X API overview](https://docs.x.com/x-api/overview)
- [Pricing](https://docs.x.com/x-api/getting-started/pricing)
- [OAuth 2.0 Authorization Code with PKCE](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)
- [Manage posts and replies](https://docs.x.com/x-api/posts/manage-tweets/introduction)
- [Conversation IDs](https://docs.x.com/x-api/fundamentals/conversation-id)
- [Media upload](https://docs.x.com/x-api/media/introduction)
- [Metrics](https://docs.x.com/x-api/fundamentals/metrics)
- [Webhooks](https://docs.x.com/x-api/webhooks/introduction)
- [Rate limits](https://docs.x.com/x-api/fundamentals/rate-limits)

### Bluesky / AT Protocol

- [AT Protocol OAuth profile](https://atproto.com/specs/oauth)
- [Creating a post](https://docs.bsky.app/docs/tutorials/creating-a-post)
- [Video](https://docs.bsky.app/docs/tutorials/video)
- [Rate limits](https://docs.bsky.app/docs/advanced-guides/rate-limits)
- [Firehose and Jetstream](https://docs.bsky.app/docs/advanced-guides/firehose)
- [Get post thread](https://docs.bsky.app/docs/api/app-bsky-feed-get-post-thread)
- [List notifications](https://docs.bsky.app/docs/api/app-bsky-notification-list-notifications)

### LinkedIn

- [Getting access](https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access)
- [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api)
- [Comments API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api)
- [Social actions and reactions](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/network-update-social-actions)
- [Organization social action notifications](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-social-action-notifications)
- [Organization share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics)
- [Community Management access tiers](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-api-migration-guide)
- [Rate limiting](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits)

### Twitch

- [Twitch API](https://dev.twitch.tv/docs/api/)
- [OAuth authentication](https://dev.twitch.tv/docs/authentication/)
- [Scopes](https://dev.twitch.tv/docs/authentication/scopes/)
- [Video broadcast / live ingest](https://dev.twitch.tv/docs/video-broadcast/)
- [EventSub](https://dev.twitch.tv/docs/eventsub/)
- [API rate-limit guide](https://dev.twitch.tv/docs/api/guide/)

## Revalidation checklist

Before enabling a real adapter in production:

1. Pin the provider API version and record the revalidation date.
2. Confirm the app product, review, business verification and account type.
3. Run OAuth with the minimum requested scopes and store the actual granted set.
4. Run adapter contract tests against a provider-owned sandbox/test account where one
   exists; otherwise use an isolated internal account.
5. Confirm current upload constraints, quota headers, cost controls and token rotation.
6. Verify webhook challenge, signature, replay window and duplicate delivery behavior.
7. Record unsupported operations as explicit capability reasons visible in the UI.
