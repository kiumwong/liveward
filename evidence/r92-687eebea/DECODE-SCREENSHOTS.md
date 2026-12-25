# Screenshots are base64-encoded text

The GitHub push route available to Job accepts UTF-8 text only, so each PNG screenshot is stored as `evidence/<name>.png.b64`. Restore them before opening `preview.html`:

```sh
cd evidence/r92-687eebea
for f in evidence/*.png.b64; do base64 -d "$f" > "${f%.b64}"; done
sha256sum -c SHA256SUMS
```

`SHA256SUMS` covers every original package file, including each decoded PNG, so reviewers can verify byte-identical evidence. No tarball is included. This branch is evidence only: draft, switched off, nothing live changed, design parity not claimed, mocked proof does not replace real-backend proof.
