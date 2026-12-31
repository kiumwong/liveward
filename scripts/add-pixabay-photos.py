#!/usr/bin/env python3
"""Add the photos in scripts/pixabay-picks.json to the Pixabay set (#165).

Dev-time tool only; never run by the Worker or CI. For each pick
({id: "<group>.<slot>", sourceId, title}) that public/pixabay-photos.js does
not have yet, it reads the photo's record from the Pixabay API, refuses it
unless Pixabay lists it as a photo that is not AI generated, downloads the
image, writes WebP variants with the same sizes and caps as
build-pixabay-photos.py, and adds the record. Existing photos are untouched.

Every pick was looked at by a person or agent before it was listed; the title
says what the photo shows and becomes its alt text and its line in the
generation prompt.

Usage: PIXABAY_API_KEY=... python3 scripts/add-pixabay-photos.py
Then:  npx prettier --write public/pixabay-photos.js
"""
import datetime
import importlib.util
import io
import json
import os
import re
import subprocess
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.normpath(os.path.join(HERE, "..", "public"))
MODULE = os.path.join(PUBLIC, "pixabay-photos.js")

_spec = importlib.util.spec_from_file_location(
    "build_pixabay", os.path.join(HERE, "build-pixabay-photos.py"))
build = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(build)


def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "photo-builder/1.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def fetch(pick):
    query = urllib.parse.urlencode({"key": os.environ["PIXABAY_API_KEY"], "id": pick["sourceId"]})
    hit = json.loads(get("https://pixabay.com/api/?" + query))["hits"][0]
    tags = [t.strip().lower() for t in hit["tags"].split(",")]
    if hit["type"] != "photo" or hit.get("isAiGenerated") or "ai generated" in tags:
        raise SystemExit(f"{pick['id']}: not a real photograph on Pixabay")
    assert hit["id"] == pick["sourceId"]
    group, slot = pick["id"].split(".")
    try:
        return pick, hit, variants_for(hit, get(hit["largeImageURL"]), group, slot)
    except build.OverCap:
        return pick, hit, None


def encode_within_cap(im, width, cap, tmp):
    # Very detailed photos step down in width. A hero always has a variant
    # wider than 600px (the 45,000-char cap) and a smaller one for tight pages.
    for step in [800, 720, 640] if width == 800 else [600, 480, 400]:
        try:
            return build.encode(im, step, cap, tmp)
        except build.OverCap:
            pass
    raise build.OverCap("too detailed for the size cap")


def variants_for(hit, raw, group, slot):
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    folder = os.path.join(PUBLIC, "photos", group)
    os.makedirs(folder, exist_ok=True)
    tmp = os.path.join(folder, f".{slot}.tmp.webp")
    out = []
    for width, cap in build.HERO if slot == "hero" else build.PRODUCT:
        v = encode_within_cap(im, width, cap, tmp)
        v["path"] = f"photos/{group}/{slot}-{hit['id']}-{v['sha256'][:8]}-{v['width']}.webp"
        os.replace(tmp, os.path.join(PUBLIC, v["path"]))
        out.append(v)
    if os.path.exists(tmp):
        os.remove(tmp)
    return out


def main():
    with open(MODULE, encoding="utf-8") as f:
        source = f.read()
    header = source[:source.index("export const")]
    assets = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "const m = await import(process.argv[1]);"
        "console.log(JSON.stringify(m.PIXABAY_PHOTO_CATALOG))", "file://" + MODULE]))
    have = {a["id"] for a in assets}
    with open(os.path.join(HERE, "pixabay-picks.json"), encoding="utf-8") as f:
        picks = [p for p in json.load(f) if p["id"] not in have]
    too_detailed = []
    today = datetime.date.today().isoformat()
    # The API allows 100 requests a minute.
    for start in range(0, len(picks), 40):
        if start:
            time.sleep(10)
        with ThreadPoolExecutor(6) as pool:
            for pick, hit, variants in pool.map(fetch, picks[start:start + 40]):
                if variants is None:
                    too_detailed.append(pick["id"])
                    continue
                group, slot = pick["id"].split(".")
                page = hit["pageURL"]
                if not re.fullmatch(rf"https://pixabay\.com/photos/[a-z0-9-]+-{hit['id']}/", page):
                    raise SystemExit(f"{pick['id']}: unexpected page URL {page}")
                assets.append({
                    "id": pick["id"], "industry": group, "slot": slot,
                    "title": pick["title"], "displayTitle": pick["title"],
                    "creator": hit["user"],
                    "creatorUrl": f"https://pixabay.com/users/{hit['user'].lower()}-{hit['user_id']}/",
                    "source": "pixabay", "sourceId": hit["id"], "sourceUrl": page,
                    "license": build.LICENSE, "licenseUrl": build.LICENSE_URL,
                    "attribution": f"“{pick['title']}” by {hit['user']} on Pixabay ({build.LICENSE})",
                    "retrieved": today, "verified": today, "evidenceUrl": page,
                    "screening": {"type": "photo", "aiGeneratedTag": False},
                    "variants": variants,
                })
    if too_detailed:
        raise SystemExit("too detailed for the size caps, pick another: " + ", ".join(too_detailed))
    with open(MODULE, "w", encoding="utf-8") as f:
        f.write(header + "export const PIXABAY_PHOTO_CATALOG = "
                + json.dumps(assets, indent=2, ensure_ascii=False) + ";\n")
    print(f"added {len(picks)} photos; {len(assets)} in the catalog")


if __name__ == "__main__":
    main()
