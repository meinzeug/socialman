# Official Platform Capability Matrix

Research date: **2026-08-19**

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
| Instagram | Implemented connection path: Instagram API with Facebook Login using `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_insights` plus Page discovery permissions. Instagram Login with `instagram_business_*` is an alternative future flow. | Business or Creator account linked to a Facebook Page for the implemented flow. Standard Access serves accounts owned/managed by app roles; external SaaS use needs App Review/Advanced Access and normally Business Verification. Stories via the Facebook-login surface are Business-account restricted. | Graph API v26.0 is pinned. Publish media through containers; validate container state and 24 h expiry. API-published content has an account publishing limit exposed by the API (Meta documents a rolling 24 h limit; read it at runtime). Reels accept provider-specific formats/durations. Insights have account-size, media-age and time-range gaps; empty data is not zero. Prefer comment webhooks and consume dynamic usage headers. |
| Facebook | Pages API, Video/Reels API, Graph Webhooks, Page Insights; typical scopes include `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_posts`, `pages_manage_engagement`, `pages_manage_metadata`, `read_insights` as required | Page access token plus suitable Page task/role. Personal-profile publishing is not available. Third-party customer use requires the corresponding App Review/Advanced Access and commonly Business Verification. | Limits are business-use-case and endpoint dependent. Persist `X-App-Usage`, `X-Page-Usage` and `X-Business-Use-Case-Usage`; do not encode one global number. Reels and normal videos have different media requirements. Webhook subscription and signature verification are mandatory for event-driven sync. |
| Threads | Threads API (`threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies`, `threads_manage_insights`, `threads_delete` where granted) | Meta app with the Threads use case; review/access-mode requirements apply for external users. User grants can be narrower than requested scopes. | Text, image, video and carousel publishing are official. Containers expire if not published. The quota endpoint exposes live per-account publishing/reply/deletion usage (official examples show separate rolling 24 h limits). Reply read, reply creation and hide/unhide are supported; deleting someone else's reply is not equivalent to hiding it. No current official Threads reply-ingestion webhook was found, so use cursor polling with conservative backoff. |
| X | X API v2, OAuth 2.0 Authorization Code + PKCE; scopes such as `tweet.read`, `tweet.write`, `users.read`, `offline.access`, `media.write`, `tweet.moderate.write`, `like.read`, `like.write` | Developer project/app and prepaid access. Product availability and spend caps apply; enterprise is required for selected high-volume capabilities. | Pay-per-use pricing and monthly read caps are independent of endpoint rate windows. Example documented windows include 100 post creates/user/15 min and 10,000/app/24 h, but headers and current docs are authoritative. Replies are posts sharing a conversation ID, so inbox completeness depends on search/stream access. Own-post private/organic/promoted metrics have time limits. |
| Bluesky | AT Protocol repository/lexicon APIs; OAuth 2.1 profile with PKCE, PAR and DPoP; `app.bsky.feed.*`, `app.bsky.notification.*`, blob upload | No centralized business account or conventional app review, but clients must publish OAuth metadata, resolve user DIDs/PDS hosts and comply with provider/developer guidelines. Bluesky-hosted video upload requires verified email. | Limits can differ by PDS. Bluesky documents 5,000 write points/hour and 35,000/day per DID; create/update/delete cost 3/2/1. PDS request example: 3,000/5 min/IP. Image blobs are max 2 MB in the posting guide; PDS blob hard cap is 50 MB. Firehose/Jetstream are streams, not signed per-tenant webhooks; federation requires idempotent cursoring. Only the author's own records can be deleted. |
| LinkedIn | Posts API, Comments API, Social Actions/Reactions, Organization Social Action Notifications, Organization Share Statistics; open `w_member_social`; restricted member-read/feed and organization permissions as applicable | Personal posting is available through an open product, but member reads are restricted. Organization/community management requires product access, legal organization information, company-page verification and app review; the user needs the relevant organization role. Monthly API version headers are mandatory. | Development tier documents 500 app calls/day and 100/member/day, no batch get, no social-action webhooks and up to 12 months of data. Standard tier requires vetting and a successful screencast review. Endpoint member/app limits reset at midnight UTC and are returned in headers. Organization analytics are not equivalent to personal analytics. No hide-comment endpoint. |
| Twitch | OAuth 2.0; Helix API; EventSub; Send Chat Message; scopes such as `user:read:chat`, `user:write:chat`, bot scopes and moderator scopes | Registered Twitch app; broadcaster/moderator authorization for moderation. Tokens must be validated server-side. EventSub transport determines app/user token requirements. | Twitch has live RTMP ingest, not a general API for uploading a prepared VOD/social video. The Inbox can normalize live chat messages, not nonexistent VOD comments. EventSub is at-least-once and messages must be deduplicated; webhook timestamps/signatures protect against replay. Helix uses endpoint/token buckets and rate-limit headers; chat sending has additional limits. Public APIs expose only limited creator analytics. |

## Operation-level capability records

These records expand every summary cell. `App gate` includes product approval, review,
verification, account type and role requirements. Limits are representative official
defaults or mechanisms as of the research date; live provider responses and the linked
documentation take precedence.

YouTube upload/quota documentation was revalidated on **2026-08-18**: the current
granular default is 100 `videos.insert` calls per day at one Video Upload bucket unit
each, with daily reset at midnight Pacific Time.

### TikTok

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | ✅ | Login Kit + User Info | `user.info.basic`; stats need `user.info.stats` | Basic identity consent; additional scopes require pre-approval. Access 24 h; refresh 365 d and rotating. |
| Video / native short | 🟨 | Content Posting Direct Post or Upload | `video.publish` or `video.upload` | Product approval and audit for public posting; unaudited content is private/`SELF_ONLY`, max five test users/24 h. Creator daily post cap applies. |
| Images | 🟨 | Content Posting photo post | `video.publish` | Audited Direct Post; photo URLs/domains must satisfy transfer/ownership rules. |
| Read comments | ❌ | No applicable commercial Creator API | none | Research API access is limited to qualifying approved researchers and is not a creator/SaaS substitute. |
| Reply/delete/hide comments | ❌ | None | none | No official commercial operation; UI must explain unavailability. |
| Likes | 🟨 read counts only | Video Query/Display fields | `video.list` and approved fields | Like counts are metadata; no like/unlike action for managed comments/posts through this product. Display calls document 600 requests/minute/token. |
| Analytics | 🟨 | User Info + Video Query | `user.info.stats`, `video.list` | Public/account/video counters only; not a full creator analytics surface. |
| Webhooks | 🟨 | TikTok Webhooks | product/event dependent | Auth removal and posting/upload lifecycle events; no general comment webhook. At-least-once, retries up to provider window; deduplicate. |

### YouTube

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/channel | ✅ | Google OAuth + Channels | `youtube.readonly` or operation-specific scope | OAuth consent/configuration; sensitive-scope verification as applicable; no service accounts. |
| Video upload | ✅ | Data API `videos.insert` | `youtube.upload` | Unverified post-2020 API projects upload private until audit. Current default Video Upload bucket: 100 uploads/day; max upload 256 GB. |
| Shorts | 🟨 | Same `videos.insert` | `youtube.upload` | No Shorts endpoint. YouTube classifies qualifying square/vertical videos (currently up to three minutes); normal upload/audit quota applies. |
| Images | ❌ standalone | `thumbnails.set` only | `youtube.upload` | Custom thumbnail is attached to a video; it is not an image post. JPEG/PNG up to 2 MB; channel thumbnail eligibility/policy applies; approximately 50 quota units. |
| Read comments | ✅ | `commentThreads.list`, `comments.list` | public reads may use API key; managed/private context uses read/force-SSL scope | General quota applies; pagination and disabled comments must be handled. |
| Reply | ✅ | `comments.insert` | `youtube.force-ssl` | Authorized user/channel context; documented cost 50 units. |
| Delete / moderate / hide-like state | 🟨 | `comments.delete`, `comments.setModerationStatus` | `youtube.force-ssl` | Owner authorization. `heldForReview`, `published`, `rejected` are YouTube states—not generic reversible hide. Writes commonly cost 50 units. |
| Likes | 🟨 | statistics fields; `videos.rate` for user rating | read scope/API key; rating uses `youtube.force-ssl` | Read counts and a connected user's rating are distinct. No channel-owner API to arbitrarily alter viewer likes/comments. |
| Analytics | ✅ | YouTube Analytics v2 `reports.query` | `yt-analytics.readonly` plus required YouTube read scope | Channel owner; content-owner reports require eligible content-owner/YPP context. Dimensions/metrics and data retention policies apply. Social MAN's configured request ceiling is only an internal safety budget; the Google Cloud project remains authoritative for live limits. |
| Webhooks | 🟨 | WebSub push notifications | channel feed subscription | Video additions/title/description changes only; no comment events, so inbox comments poll. |

### Instagram

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | 🟨 implemented, approval pending | Facebook Login for Business + `/me/accounts?...instagram_business_account` | `pages_show_list`, `pages_read_engagement`, `instagram_basic` | Professional Business/Creator linked to an eligible Page. Effective grants are read after exchange; external customers need Advanced Access/App Review and normally Business Verification. |
| Video / Reels | ✅ | media container + publish | `instagram_business_content_publish` | Professional account, App Review/Advanced Access for third-party service. Container status/expiry and rolling account publishing limit apply. |
| Stories | 🟨 | media container + publish | content-publish permission | Account/flow restrictions; Business account required on documented Facebook-login surface. Treat at runtime as separate capability. |
| Images/carousels | ✅ | media and carousel containers + publish | `instagram_business_content_publish` | Publicly reachable or supported resumable media; carousel child/count/format limits; rolling publishing limit. |
| Read comments/replies | ✅ | media comments/replies + webhooks | `instagram_business_basic`, `instagram_business_manage_comments` | Owned/managed professional media; external customer access needs review. Webhooks preferred to limit polling. |
| Reply | ✅ | comment reply endpoint | `instagram_business_manage_comments` | Same account/access gates and usage limits. |
| Delete | ✅ | comment delete endpoint | `instagram_business_manage_comments` | Only where connected account is authorized to moderate; audit as irreversible unless provider behavior proves otherwise. |
| Hide/unhide | ✅ | comment hide endpoint | `instagram_business_manage_comments` | Moderatable comments only; separate from disabling comments on a media object. |
| Likes | 🟨 read counts | comment/media fields and Insights | basic/comment or insights scope by field | Counts may be available; no general comment like/unlike operation in the intended API surface. |
| Analytics | ✅ account + restricted Reel media implementation | Account/Media Insights | `instagram_manage_insights` + `instagram_basic` for the implemented Facebook Login flow; `instagram_business_manage_insights` + basic for Instagram Login | Deployed adapter ingests definition-versioned daily account `views`, `reach`, `profile_views` and lifetime `shares`/`comments` for owned Reels. Account and media scopes remain separate. Other media metrics stay disabled until type-specific fixtures exist. Owned professional accounts/media; follower threshold, media age, metric/time range and ads exclusions apply. Empty data is not zero. |
| Webhooks | ✅ | Instagram Webhooks (`comments`, `live_comments`, etc.) | app subscription plus granted product permissions | Verify signature, subscribe correct account/app and deduplicate delivery. |

### Facebook Pages

| Function | Status | Official API | Minimum representative permission | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/Page discovery | 🟨 | Facebook Login + `/me/accounts` | `pages_show_list`, operation read permissions | Facebook Pages only; Page task/role. External customer use needs reviewed Advanced Access and commonly Business Verification. |
| Text/image/video posts | ✅ | Pages Feed/Photos/Video APIs | `pages_manage_posts`, relevant read permissions | Page access token and task; no personal-profile publishing. Media/endpoint-specific limits and dynamic usage headers apply. The deployed adapter fixture-tests all three forms. |
| Reels | ✅ | Page Video Reels publishing flow | `pages_manage_posts` | Page access/task; start/upload/finish flow and Reel media constraints. The deployed adapter checkpoints every phase and restricts credential-bearing transfer to Meta's exact upload host. |
| Read comments | ✅ | Graph comments/feeds | `pages_read_engagement`; user-authored Page content may require `pages_read_user_content` | Page access and reviewed permission for external Pages. Cursor paging and dynamic Page/app quotas. |
| Reply | ✅ | comments endpoint | `pages_manage_engagement` | Page task/authorization and App Review for managed external Pages. |
| Delete | ✅ | Graph comment delete | `pages_manage_engagement` | Only comments the Page can moderate; provider semantics determine reversibility. |
| Hide/unhide | ✅ | comment `is_hidden` update | `pages_manage_engagement` | Page-moderatable comment; distinct from deletion. |
| Likes/reactions | ✅/🟨 | reactions/likes edges and fields | Page read/manage engagement as operation requires | Read and Page reaction operations depend on object/task; never infer permission from counts alone. |
| Analytics | ✅ restricted account implementation; live approval pending | Page Insights | `read_insights`, Page read permissions | The deployed v26 adapter ingests definition-versioned daily `page_media_view` and `page_post_engagements` reports over windows of at most 90 days. Deprecated `page_impressions` is deliberately rejected and media views are not equated with legacy impressions. Metric availability still varies by Page; empty data is not zero. Approved-account evidence remains required before release. |
| Webhooks | ✅ | Webhooks for Pages | `pages_manage_metadata` plus Page subscription/task | Verify signature and subscription; use dynamic `X-App-Usage`, `X-Page-Usage`, `X-Business-Use-Case-Usage`. |

### Threads

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | ✅ | Threads OAuth/User API | `threads_basic` | Threads use case and external-user access/review as applicable. |
| Text/image/video/carousel | ✅ | Threads media container + publish | `threads_content_publish` | Container expiry; carousel maximum and media constraints. Live publishing quota must be queried. |
| Shorts/Reels/Stories | ❌ distinct type | None | none | Video Threads exist, but no separate Reel/Story product type. |
| Read replies/conversations | ✅ | Replies and conversation endpoints | `threads_read_replies` | Access limited to relevant Threads/replies; pagination and reply-control state apply. |
| Reply | ✅ | create Thread as reply | `threads_content_publish` and applicable reply permission | Separate reply quota exposed by publishing-limit endpoint. |
| Delete | 🟨 | Delete owned Thread/reply | `threads_delete` | Own content only; does not authorize deleting arbitrary user replies. Deletion quota is separately exposed. |
| Hide/unhide | ✅ replies | reply management | `threads_manage_replies` | Top-level/managed replies under supported controls. |
| Likes | 🟨 counts | Thread fields/Insights | basic or `threads_manage_insights` by metric | Engagement counts; no general like/unlike action documented for this management workflow. |
| Analytics | ✅ | Thread/User Insights | `threads_manage_insights` | Only documented metrics and eligible owned account/content. |
| Webhooks | ❌ suitable inbox | No current official reply-ingestion webhook found | none | Cursor polling with saved state/backoff; revalidate before adapter release. |

### X

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | ✅ | OAuth 2.0 Authorization Code + PKCE | `users.read`, operation scopes; `offline.access` for refresh | Developer app/project and prepaid access. |
| Text/image/video posts | ✅ | Posts API + Media Upload | `tweet.write`, `users.read`, `media.write` | Pay-per-use/spend cap plus endpoint windows. Media category/size constraints apply. |
| Shorts/Reels/Stories | ❌ distinct type | None | none | Video is attached to a normal post. |
| Read replies | 🟨 | post lookup, conversation/search, mentions or activity stream | `tweet.read`, `users.read` | Completeness depends on purchased search/stream access and read cap; replies are posts sharing conversation ID. |
| Reply | ✅ | create post with reply reference | `tweet.write`, `users.read` | Content-create charge and rate window; stable idempotency/reconciliation required. |
| Delete | 🟨 | delete post | `tweet.write`, `users.read` | Connected user's own post/reply only; charged/rate-limited operation. |
| Hide/unhide | ✅ | hidden replies endpoint | `tweet.moderate.write` plus reads | Only replies to a post the authenticated user controls. |
| Likes | ✅ | liking-users plus like/unlike endpoints | `like.read`/`like.write`, `tweet.read`, `users.read` | Separate per-user/app rate windows and usage charges. |
| Analytics | 🟨 | post metrics fields | `tweet.read`, `users.read`; user-context for non-public metrics | Private/organic/promoted own-post metrics have recency/access restrictions; pay-per-use. |
| Webhooks | 🟨 | X webhooks/activity subscriptions | OAuth/app access per subscription | Product/access-dependent and billable; signature and duplicate handling required. |

### Bluesky / AT Protocol

| Function | Status | Official API/lexicon | Authorization | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | ✅ | AT Protocol OAuth + identity/PDS resolution | OAuth profile with PKCE, PAR, DPoP; current transition/lexicon permissions | Public client metadata URL; no client secret assumption. Refresh tokens rotate/single-use. Provider/PDS differences apply. |
| Text/image post | ✅ | `com.atproto.repo.createRecord` with `app.bsky.feed.post`; blob upload | authorized repository writes | Up to four images, posting guide max 2 MB/image. Write points: create 3. |
| Video | ✅ | video/blob upload + post record | authorized repository write; Bluesky video service auth | Verified email for Bluesky-hosted accounts, account daily video quota; PDS blob hard cap documented separately. |
| Shorts/Reels/Stories | ❌ distinct type | None | none | Video is a feed post. |
| Read replies | ✅ | `app.bsky.feed.getPostThread`, notifications/stream | public or authorized read as endpoint requires | Federation/eventual consistency; cursor and record URI/CID identity. |
| Reply | ✅ | create feed-post record with root/parent refs | authorized repository write | Same write-point limits and strong references. |
| Delete | 🟨 | `com.atproto.repo.deleteRecord` | repository owner authorization | Own record only; delete costs 1 write point. |
| Hide | ❌ global | no generic hide of another user's reply | none | Thread gates, mute/block/report are different explicit future capabilities. |
| Likes | ✅ | `app.bsky.feed.like` record create/delete and public read APIs | repository write for action | Create/delete write points; like is a record, not a mutable Boolean endpoint. |
| Analytics | 🟨 | public post/profile fields | public/authorized read | Public counters only; no universal private creator analytics product. |
| Webhooks | 🟨 stream | Firehose/Jetstream (and deployable ecosystem consumers) | stream/service dependent | Not per-workspace signed webhook. Persist cursor and deduplicate repo operations; provider availability differs. |

### LinkedIn

| Function | Status | Official API | Minimum representative permission | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/account | ✅ | LinkedIn OAuth | OIDC/basic permissions; requested social product permission | `w_member_social` is open for member posting; most reads and organization access need approved products. |
| Text/image/video/document | ✅ | Posts API + asset upload | `w_member_social` for member; current organization write/feed permission for organization | Organization role and Community Management approval. Monthly version header mandatory. Development tier quotas apply. |
| Shorts/Reels/Stories | ❌ distinct type | None | none | Video/document post only; no equivalent official format endpoint. |
| Read comments | 🟨 | Comments API | current member/organization social-feed read permission | Member reads are restricted; organization Community Management access/vetting. |
| Reply/create comment | ✅/🟨 | Comments API | current member/organization social-feed write permission | Actor authorization and approved product; development tier per-app/member quotas. |
| Delete | ✅/🟨 | Comments delete | matching write permission | Only actor/organization-managed eligible comments; role/product gates. |
| Hide | ❌ | None | none | No official hide-comment operation in this surface. |
| Likes/reactions | ✅/🟨 | Social Actions/Reactions | corresponding member/organization read/write permission | Product approval and role; reactions are distinct types. |
| Analytics | 🟨 | Organization Share Statistics | organization admin/statistics permissions such as `rw_organization_admin` | Organization organic data; documented rolling time window, not personal universal analytics. |
| Webhooks | 🟨 | Organization Social Action Notifications | organization administration permission and validated webhook | Disabled in Community Management Development tier; Standard tier/vetting required. Public organization posts only. |

### Twitch

| Function | Status | Official API | Minimum representative scope | App gate and limits |
| --- | --- | --- | --- | --- |
| Login/channel | ✅ | Twitch OAuth + Helix | endpoint-specific user scopes | Registered app; validate access tokens server-side. |
| Video upload | ❌ | No prepared VOD upload API; live ingest is RTMP | none | Live broadcast is a separate operational workflow. Get/delete VOD and create clip do not equal upload. |
| Shorts/Reels/images | ❌ | None | none | Not Twitch content types accessible as social posts. |
| Read comments | 🟨 live chat | EventSub Chat Message / chat APIs | `user:read:chat` plus bot/broadcaster conditions | Only live chat, not VOD comments. EventSub transport/token conditions and at-least-once delivery apply. |
| Reply | ✅ live chat | Send Chat Message | `user:write:chat` plus bot/broadcaster scopes where required | Chat send rate limits are separate from Helix token bucket. |
| Delete/moderate | ✅ live chat | Delete Chat Messages; bans/timeouts | `moderator:manage:chat_messages` and/or banned-user moderation scope | Authorized broadcaster/moderator relationship required. Deletion/timeout/ban are separate actions. |
| Hide | ❌ | None | none | No generic hidden chat-message state. |
| Likes | ❌ | None | none | No equivalent VOD/comment likes API. |
| Analytics | 🟨 | Helix stream/video resources; limited analytics APIs for games/extensions | endpoint-specific | Does not reproduce the creator dashboard's full private channel analytics. Token bucket headers are authoritative. |
| Webhooks | ✅ | EventSub webhook/WebSocket/conduits | subscription-specific app/user auth | At-least-once, message-ID dedupe, signature and 10-minute replay-window checks. |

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

- [Graph API v26.0 changelog](https://developers.facebook.com/docs/graph-api/changelog/version26.0)
- [Facebook Pages API getting started](https://developers.facebook.com/docs/pages-api/getting-started/)
- [Instagram API with Facebook Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/)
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
