# Media Pipeline

## Trust boundary and upload protocol

Uploaded bytes never pass through a normal API request. An authenticated user with
`MEDIA_WRITE` creates a bounded upload session containing the original display name,
an allowlisted MIME type and an exact size (maximum 5 GiB). The API stores an
`UPLOADING` asset and returns a 15-minute S3 `PutObject` signature for an opaque,
workspace-prefixed key. The signature binds content type, content length and immutable
asset/workspace metadata. This follows the official AWS SDK v3
[`PutObjectCommand` presigning pattern](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_s3_code_examples.html).

Completion performs `HeadObject` and compares size, type and asset metadata. Passing
that check moves the object only to `QUARANTINED`; it is never publishable yet.

## Inspection worker

The worker leases quarantined assets using `FOR UPDATE SKIP LOCKED`, attempt limits,
stale-lease recovery and optimistic state versions. It downloads into a mode-`0600`
file inside a random OS temp directory while enforcing the declared byte ceiling. The
directory is removed in a `finally` block.

Inspection then:

1. computes SHA-256 over the actual bytes;
2. detects MP4/MOV/WEBM/JPEG/PNG/WEBP from magic bytes rather than name or request MIME;
3. verifies detected kind/type and exact size against the signed declaration;
4. invokes FFprobe with an argument array, `shell:false`, an absolute server-generated
   path, output limit and deadline;
5. schema-validates JSON and normalizes container, codecs, resolution, FPS, bitrate,
   audio and duration.

FFprobe JSON output and stream/container inspection use the documented
[`-show_streams`, `-show_format` and JSON writer](https://www.ffmpeg.org/ffprobe-all.html).
Invalid media becomes `REJECTED`; transient storage failures use bounded retry.

Successful inspection atomically marks the asset `READY`, writes the immutable
`original` media variant and emits `media.ready`. Content creation accepts only a ready
asset whose media kind matches every account-specific content variant.

## Publishing handoff and future variants

Publishing stores object keys, never durable public URLs. Immediately before an adapter
call, the worker creates a 15-minute signed `GetObject` URL and passes it with verified
MIME, SHA-256, size and probe dimensions. The adapter receives no storage credential.

The `media_variants` model and storage port already support additional FFmpeg output
profiles. Platform-specific transcodes will be created from explicit, versioned plans;
they must pass the same signature/hash/probe checks before use. The original object is
retained according to workspace policy and never overwritten.

## Local storage

Compose creates the private MinIO bucket and applies bucket-level CORS for the default
local web origins using the official
[`mc cors set`](https://docs.min.io/aistor/reference/cli/mc-cors/mc-cors-set/)
workflow. Production origins, encryption, lifecycle, object versioning and IAM are
deployment settings and must not inherit the local CORS document.
