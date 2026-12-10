# Bounded reference acquisition for oversized pages

Tracks issue #54. This document describes the branch behavior, not a verified
production deployment or a verified successful Bibble and Sip analysis.

The existing public-reference fetch stops buffering HTML past 512 KiB. A page
that crosses that delivered-byte ceiling can now supply static structural observations
from the retained byte prefix. A non-rendering scanner skips head/raw-text and
inert content and emits only bounded allowlisted tag markers, at most 100,000
characters. Thus a long head does not hide later useful structure within the cap. If it does not, the size error directs the user to another page.
Content-Length is not trusted as proof of delivered bytes. Cancellation starts
when the stream crosses the cap; a transport chunk already delivered can cross
the threshold, but only its bounded prefix is decoded. A deadline also cancels
a pending body read without waiting for the source to finish cancellation.

Partial references are labeled in Studio and in typed generation evidence.
This path deliberately does not infer typography, color, or measured layout.
They do not trigger additional stylesheet retrieval or browser projection and
are not described as a complete or measured page. The existing deadline and
DNS, redirect, content-type, and stylesheet checks still apply to their normal
paths. No new network reach, binding, credential, inference call, or quota is
required. The previous behavior is restored by reverting the isolated PR.

Acceptance: use synthetic complete, oversized, chunked, multibyte, malformed,
timed-out, blocked, or unsafe responses. Confirm a usable oversize prefix is
labeled, unusable prefixes fail clearly, the stream is canceled, and the normal
reference path is unchanged. Do not infer real-site acceptance from fixtures.
