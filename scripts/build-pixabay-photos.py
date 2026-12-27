#!/usr/bin/env python3
"""Build the inert Pixabay photo set under public/photos (issue #165).

Dev-time tool only. It reads the 30 Pixabay photographs and their
provenance (fixtures dir: provenance.json + picks.json + the original
JPEGs), re-encodes each photo as WebP at the derivative sizes the 160k
document budget allows, and writes:

  public/photos/<industry>/<slot>-<sourceId>-<sha8>-<width>.webp
      one content-addressed file per variant (sha8 = first 8 hex digits
      of the file's sha256, so a replaced photo gets a new URL)
  public/pixabay-photos.js
      metadata-only catalog module: provenance, per-variant size, sha256
      and catalog-relative path (photos/...)

Nothing in the Worker or Studio reads these files yet. The ASSETS switch
(#165 slice 2, Muse) wires them into the resolver through env.ASSETS, so
this change is inert until then.

No network, no inference, no credentials. The originals are not in the
repo; the chain is: sourceUrl -> re-download the original -> re-run this
script -> the same WebP bytes (PIL WebP encoding is deterministic for the
same input, settings and PIL version).

Usage:
  python3 scripts/build-pixabay-photos.py <fixtures-dir>
"""
import hashlib
import json
import os
import shutil
import sys

from PIL import Image

# Same widths as the bundled CC0 set (scripts/build-curated-photos.py):
# hero 800 and 600, products 600, WebP method 6. Each variant must fit the
# #165 per-asset caps, measured as base64 characters because the resolver
# embeds it as a data: URI: hero 800 <= 45,000, every 600 variant <= 28,000.
# Quality starts at 60 and steps down to 35 until the variant fits. A
# product photo too detailed to fit at 600 px falls back to 480 px (same
# cap); a hero too detailed to fit at 800 px ships only its 600 variant.
# The build fails rather than ship an over-cap file.
HERO = [(800, 45000), (600, 28000)]
PRODUCT = [(600, 28000)]
SLOTS = {"hero": HERO, "product-1": PRODUCT, "product-2": PRODUCT}
QUALITIES = [60, 55, 50, 45, 40, 35]
PRODUCT_FALLBACK_WIDTH = 480


class OverCap(Exception):
    pass

LICENSE = "Pixabay Content License"
LICENSE_URL = "https://pixabay.com/service/license-summary/"


def base64_chars(n):
    return (n + 2) // 3 * 4


def encode(im, width, cap, path):
    ow, oh = im.size
    h = round(oh * width / ow)
    resized = im.resize((width, h), Image.LANCZOS)
    for quality in QUALITIES:
        resized.save(path, "WEBP", quality=quality, method=6)
        with open(path, "rb") as f:
            raw = f.read()
        assert raw[:4] == b"RIFF" and raw[8:12] == b"WEBP", "not WebP bytes"
        if base64_chars(len(raw)) <= cap:
            return {"width": width, "height": h, "quality": quality,
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "bytes": len(raw), "base64Chars": base64_chars(len(raw)),
                    "capBase64Chars": cap}
    raise OverCap(f"{path}: over the {cap}-char cap even at q{QUALITIES[-1]}")


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    fixtures = sys.argv[1]
    public = os.path.normpath(os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "public"))
    out = os.path.join(public, "photos")
    module = os.path.join(public, "pixabay-photos.js")
    with open(os.path.join(fixtures, "provenance.json")) as f:
        prov = json.load(f)
    with open(os.path.join(fixtures, "picks.json")) as f:
        picks = {p["slot"]: p for p in json.load(f)}

    # Only ever clears the repo's own public/photos.
    assert os.path.basename(out) == "photos" and os.path.dirname(out) == public
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    tmp = os.path.join(out, ".tmp.webp")

    assets = []
    for asset in prov["assets"]:
        asset_id = asset["slot"]
        industry, slot = asset_id.split(".", 1)
        if slot not in SLOTS:
            raise SystemExit(f"no derivative plan for slot {asset_id}")
        if asset["license"] != LICENSE:
            raise SystemExit(f"{asset_id}: unexpected license {asset['license']}")
        pick = picks.get(asset_id)
        # Screening recorded on 2026-12-14 against the Pixabay API: real
        # photo type, no "ai generated" tag.
        if not pick or pick["type"] != "photo" or pick["ai_tag"] or not pick["verified_ok"]:
            raise SystemExit(f"{asset_id}: screening record missing or failed")
        im = Image.open(os.path.join(fixtures, asset["file"])).convert("RGB")
        os.makedirs(os.path.join(out, industry), exist_ok=True)
        widths = [(w, cap) for w, cap in SLOTS[slot]]
        variants = []
        for width, cap in widths:
            try:
                v = encode(im, width, cap, tmp)
            except OverCap:
                if slot == "hero" and width == 800:
                    # The 600 variant is required; the 800 is optional.
                    continue
                if slot == "hero":
                    raise
                v = encode(im, PRODUCT_FALLBACK_WIDTH, cap, tmp)
            rel = f"photos/{industry}/{slot}-{pick['id']}-{v['sha256'][:8]}-{v['width']}.webp"
            os.replace(tmp, os.path.join(public, rel))
            v["path"] = rel
            variants.append(v)
        assets.append({
            "id": asset_id,
            "industry": industry,
            "slot": slot,
            "title": asset["title"],
            "displayTitle": asset["title"],
            "creator": asset["creator"],
            "creatorUrl": asset["creator_url"],
            "source": "pixabay",
            "sourceId": pick["id"],
            "sourceUrl": asset["foreign_landing_url"],
            "license": LICENSE,
            "licenseUrl": LICENSE_URL,
            "attribution": asset["attribution"],
            "retrieved": prov["retrieved"],
            "verified": asset["verified"],
            "evidenceUrl": asset["evidence_url"],
            "screening": {"type": "photo", "aiGeneratedTag": False},
            "variants": variants,
        })
        print(f"{asset_id}: " + ", ".join(
            f"{v['width']}x{v['height']} q{v['quality']} {v['base64Chars']} chars"
            for v in variants))

    lines = [
        "// Generated by scripts/build-pixabay-photos.py; do not edit by hand.",
        "// Metadata-only catalog of the Pixabay photo set (#165). Paths are",
        "// relative to public/ and read through env.ASSETS. Inert: nothing",
        "// imports this module until the #165 ASSETS switch.",
        "export const PIXABAY_PHOTO_CATALOG = "
        + json.dumps(assets, indent=2, ensure_ascii=False) + ";",
        "",
    ]
    with open(module, "w") as f:
        f.write("\n".join(lines))
    total = sum(v["bytes"] for a in assets for v in a["variants"])
    print(f"wrote {out} and {module}: {len(assets)} assets, {total} WebP bytes total")


if __name__ == "__main__":
    main()
