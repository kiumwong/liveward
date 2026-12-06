# Bounded reference acquisition for oversized pages

Tracks issue #54. This document describes the branch behavior, not a verified
production deployment or a verified successful Bibble and Sip analysis.

The existing public-reference fetch stops buffering HTML past 512 KiB. A page
that crosses that delivered-byte ceiling can now supply static observations from
the existing first 100,000-character snapshot, if that prefix contains useful
structure. If it does not, the size error directs the user to another page.
Content-Length is not trusted as proof of delivered bytes. Cancellation starts
when the stream crosses the cap; a transport chunk already delivered can cross
the threshold, but only its bounded prefix is decoded.

Partial references are labeled in Studio and in typed generation evidence.
They do not trigger additional stylesheet retrieval or browser projection and
are not described as a complete or measured page. The existing deadline and
DNS, redirect, content-type, and stylesheet checks still apply to their normal
paths. No new network reach, binding, credential, inference call, or quota is
required. The previous behavior is restored by reverting the isolated PR.

Acceptance: use synthetic complete, oversized, chunked, multibyte, malformed,
timed-out, blocked, or unsafe responses. Confirm a usable oversize prefix is
labeled, unusable prefixes fail clearly, the stream is canceled, and the normal
reference path is unchanged. Do not infer real-site acceptance from fixtures.
