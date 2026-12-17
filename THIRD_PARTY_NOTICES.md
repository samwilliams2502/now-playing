# Third-party notices

Now Playing's own code is MIT licensed (see `LICENSE`). It ships these third-party files, each under its own licence.

## shazamio-core 1.3.1

- Files: `public/vendor/shazamio-core/` (`shazamio-core.js`, `shazamio-core_bg.wasm`)
- Source: https://github.com/shazamio/shazamio-core
- Licence: MIT, Copyright (c) 2024 dotX12. Full text in `public/vendor/shazamio-core/LICENSE`.
- Modified: the WebAssembly binary was run through binaryen `wasm-opt --signext-lowering` so it loads in Safari 14.0. No other changes.

shazamio-core is an independent implementation of a Shazam-compatible audio fingerprint. It is not made or endorsed by Apple or Shazam.

## Fonts

Subset to the characters the app uses and converted to WOFF/WOFF2. All three are under the SIL Open Font License 1.1. The full licence and copyright notice for each is next to the font files.

| Font | Files | Copyright | Licence file |
|---|---|---|---|
| Fraunces | `public/fonts/fraunces-*` | Copyright 2018 The Fraunces Project Authors | `public/fonts/OFL-Fraunces.txt` |
| Michroma | `public/fonts/michroma.*` | Copyright 2011 The Michroma Project Authors | `public/fonts/OFL-Michroma.txt` |
| Courier Prime | `public/fonts/courierprime*` | Copyright 2015 The Courier Prime Project Authors | `public/fonts/OFL-CourierPrime.txt` |

Under the OFL the fonts may be bundled with software but not sold on their own. None of the three declares a Reserved Font Name, so the subsets keep their original names and copyright notices.

## Data shown at runtime

Not shipped in this repo, but fetched by your Worker for liner notes and lyrics:

- **MusicBrainz** metadata, CC0. https://musicbrainz.org
- **LRCLIB** lyrics, fetched for display only and not stored beyond a 30-day cache. Lyrics remain the copyright of their owners. https://lrclib.net
- **Wikipedia** article text, CC BY-SA 4.0. The app credits the article title and licence under the text. https://en.wikipedia.org

## Trademarks

Shazam is a trademark of Apple Inc. AudioTag is a service of its respective owner. This project is not affiliated with, endorsed by or sponsored by either.
