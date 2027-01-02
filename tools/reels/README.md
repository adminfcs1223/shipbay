# ShipBay reel maker

One JSON file in, one 1080x1920 Instagram reel out: voice, captions that follow the words, brand look, real floor footage.

    ./setup.sh                          # once per machine: voice model + fonts, into ~/.cache/shipbay-reels
    python3 make.py reels/NAME.json OUT_DIR

Writes `NAME.mp4`, `NAME-cover.jpg` and `NAME-caption.txt`.

Scene `show` kinds: `order` (phone notification), `video` (`src`, `start`), `photo` (`src`), `big` (`big`, `small`), `end`.
`src` is relative to `site/assets/media`. Floor clips have an old text banner below y=765, which the maker crops off.

Rules
- Only say things already published on shipbay3pl.com, and never invent a number, client or result.
- Do not say "$0 postage markup" until Derek settles it (quotes add 5% by default).
- Nothing here posts. Derek posts it, or approves the post.
