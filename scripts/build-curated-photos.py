#!/usr/bin/env python3
"""Build public/curated-photos-data.js from the #43 fixture set.

Dev-time tool only: it reads the real CC0 photographs + provenance recorded
in ~/workspace/liveward/issue43-fixtures/provenance.json, re-encodes each
photo at the derivative sizes the 160k document budget allows, and writes a
generated JS module carrying the full provenance + base64 derivatives.

No network, no inference, no credentials. The module is the source of truth
for the curated-photo slice; re-run this script to regenerate it. The
originals are NOT in the repo (push-files cannot carry non-UTF-8 files), so
the chain is: provenance source URL -> re-download the original -> re-run
this script -> the same base64 (PIL WebP encoding is deterministic for the
same input, settings and PIL version).

Usage:
  python3 scripts/build-curated-photos.py [fixtures-dir] [output-path]
Defaults: ~/workspace/liveward/issue43-fixtures  public/curated-photos-data.js
"""
import base64
import io
import json
import os
import sys

from PIL import Image

# slot -> [(width, quality)] in preference order (largest first).
# Measured 2026-12-06 (see ~/workspace/liveward/measure-curated-derivatives.py):
# dessert hero 800/q60 = 38,428 b64 chars; florist hero 800/q60 = 118,320.
# The preflight in public/curated-photos.js picks the largest variant that
# fits the document budget; products carry a single 600px/q60 variant.
PLAN = {
    "dessert-cafe.hero": [(800, 60), (600, 60)],
    "dessert-cafe.product-1": [(600, 60)],
    "dessert-cafe.product-2": [(600, 60)],
    "dessert-cafe.product-3": [(600, 60)],
    "florist.hero": [(800, 60), (600, 60)],
    "florist.product-1": [(600, 60)],
    "florist.product-2": [(600, 60)],
    # #56 scaling: three new industries. Heroes carry 800px + 600px
    # variants (the preflight picks the largest that fits); products carry
    # a single 600px/q60 variant, as in #51.
    "restaurant.hero": [(800, 60), (600, 60)],
    "restaurant.product-1": [(600, 60)],
    "restaurant.product-2": [(600, 60)],
    "retail.hero": [(800, 60), (600, 60)],
    "retail.product-1": [(600, 60)],
    "beauty-salon.hero": [(800, 60), (600, 60)],
    "beauty-salon.product-1": [(600, 60)],
}

FIXTURES = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser(
    "~/workspace/liveward/issue43-fixtures"
)
OUTPUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "public", "curated-photos-data.js"
)


def encode(im, width, quality):
    ow, oh = im.size
    h = round(oh * width / ow)
    resized = im.resize((width, h), Image.LANCZOS)
    buf = io.BytesIO()
    resized.save(buf, "WEBP", quality=quality, method=6)
    raw = buf.getvalue()
    # Verify the bytes are really WebP (RIFF....WEBP) before trusting them.
    assert raw[:4] == b"RIFF" and raw[8:12] == b"WEBP", "not WebP bytes"
    return {"width": width, "height": h, "quality": quality,
            "bytes": len(raw), "base64": base64.b64encode(raw).decode("ascii")}


def main():
    with open(os.path.join(FIXTURES, "provenance.json")) as f:
        prov = json.load(f)
    assets = []
    total_b64 = 0
    for asset in prov["assets"]:
        slot = asset["slot"]
        if slot not in PLAN:
            raise SystemExit(f"no derivative plan for slot {slot}")
        src = os.path.join(FIXTURES, asset["file"])
        im = Image.open(src).convert("RGB")
        variants = [encode(im, w, q) for (w, q) in PLAN[slot]]
        for v in variants:
            total_b64 += len(v["base64"])
        assets.append({
            "id": slot,
            "industry": slot.split(".")[0],
            "slot": slot.split(".")[1],
            "title": asset["title"],
            "creator": asset["creator"],
            "creatorUrl": asset["creator_url"],
            "source": asset["source"],
            "sourceUrl": asset["foreign_landing_url"],
            "directUrl": asset["direct_url"],
            "license": asset["license"],
            "licenseVersion": asset["license_version"],
            "licenseUrl": asset["license_url"],
            "attribution": asset["attribution"],
            "retrieved": prov["retrieved"],
            # One-time license verification (founder decision, PR #51 comment
            # 7455742384): the date the CC0 1.0 license was verified against
            # the original provider/asset page or authoritative provider
            # metadata, and the evidence URL (the Openverse API record).
            # The catalog validator requires both; an asset without them is
            # excluded, never used.
            "verified": asset["verified"],
            "evidenceUrl": asset["evidence_url"],
            # What the photo actually depicts, as lowercase singular
            # keywords (#56: moved from a hardcoded map in the logic file
            # into the data, so adding a photo is a data change). The
            # resolver matches a slot's declared subject against these;
            # the validator requires a non-empty list.
            "subjectKeywords": asset["subject_keywords"],
            # Exact allowlisted subject phrases in canonical form
            # (lowercase, singularized, connector words dropped,
            # remaining words sorted). This is the #51 exact-phrase
            # no-false-claims rule carried in the data (#56): the
            # resolver matches a declared subject only when its full
            # normalized phrase is one of these, never on a single
            # keyword inside a longer claim. The validator requires
            # a non-empty list of canonical phrases.
            "subjectPhrases": asset["subject_phrases"],
            "variants": variants,
        })
        print(f"{slot}: " + ", ".join(
            f"{v['width']}px q{v['quality']} = {len(v['base64'])} b64 chars"
            for v in variants))

    lines = []
    lines.append("// Generated by scripts/build-curated-photos.py — do not edit by hand.")
    lines.append("// Source: the #43 fixture set (issue43-fixtures/provenance.json).")
    lines.append("// Every asset is a real CC0 1.0 photograph with a verified")
    lines.append("// commercial/redistribution right; the provenance below is the audit")
    lines.append("// record. Re-run the build script to regenerate this file, then")
    lines.append("// run `npx prettier --write public/curated-photos-data.js` — the")
    lines.append("// emitted JSON is not prettier-stable, and the repo gate requires")
    lines.append("// this file to be prettier-formatted.")
    lines.append("// Derivatives are WebP (PIL, method 6) at the sizes the 160k")
    lines.append("// document budget allows; see docs/curated-photos.md for the budget.")
    lines.append("// Each asset also carries subjectPhrases: the exact allowlisted")
    lines.append("// subject phrases (canonical form) a slot may declare for that")
    lines.append("// photo — the #51 no-false-claims rule, kept data-driven. A slot")
    lines.append("// whose declared subject is not exactly one of these phrases (or")
    lines.append("// empty, the generic illustrative-stock case) is a mismatch.")
    lines.append("// CURATED_INDUSTRY_REGISTRY is the data-driven industry registry")
    lines.append("// (#56): industry detection keywords + slot order, in priority")
    lines.append("// order (first match wins). Adding an industry is a data change.")
    lines.append("export const CURATED_PHOTO_DATA = " + json.dumps(assets, indent=2) + ";")
    lines.append("")
    lines.append(
        "export const CURATED_INDUSTRY_REGISTRY = "
        + json.dumps(prov["industries"], indent=2)
        + ";"
    )
    lines.append("")
    with open(OUTPUT, "w") as f:
        f.write("\n".join(lines))
    print(f"wrote {OUTPUT}: {len(assets)} assets, {total_b64} base64 chars total")


if __name__ == "__main__":
    main()
