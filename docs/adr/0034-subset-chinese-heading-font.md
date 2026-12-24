# ADR 0034: Cut the Chinese heading font to our own characters

**Status:** Accepted (2026-12). Revises the Chinese heading webfont of [ADR 0032](0032-daybreak-design-system.md); its goal, headings that look the same on every OS, stands.

## Context

ADR 0032 self-hosted Noto Serif SC through `@fontsource/noto-serif-sc`: about 100 slices for each of two weights, sorted by how common a character is across the whole web. Two costs showed up when we measured:

- **The rules outweighed our styles.** Each slice lists its scattered code points, so 202 `@font-face` rules made up most of the main stylesheet, which blocks the first paint of every page, English ones included.
- **Slices matched the web, not Mercury.** The characters of one heading were spread over several slices, so most pages fetched new ones: 67–434 KB for a typical set of headings.

Our own headings use few characters: about 1,200 across the dictionary, every content title, and every vocabulary translation. The text we can't list is short, mostly the learner's name in the dashboard greeting.

## Decision

- **Three files for the characters we use**, in one weight (500): `ui` (the dictionary), `titles` (each `titleZh`), `vocab` (flashcard translations). Pages share them, so they stay cached.
- **The whole font behind them**, in 24 `rest-NN` files cut in plain code-point order. A contiguous range is one short token in the CSS. Browsers check the last matching rule first, so a `rest` file (40–90 KB) loads only for a character outside the three files, such as one in a name. Without it, a name would mix Noto with the system serif inside one heading.
- **One weight.** The two semibold uses (flashcard translation, avatar initial) became medium. The design guard rejects bold `font-serif` text, which a browser would fake for Chinese.
- **Generated and committed.** `bun run content:fonts` writes `src/app/fonts/noto-serif-sc/`. `src/content/heading-glyphs.test.ts` fails when content needs a character that no group has. `@fontsource/noto-serif-sc` is now only the source for the script.

## Consequences

- Content with new characters needs `bun run content:fonts`, and the test says so. Until then those headings still render in Noto, through a `rest` file.
- The repository holds 1.8 MB of fonts. The `rest` files don't depend on content, so only the three small ones change over time.
- The source is Noto's Simplified Chinese set (about 7,500 Han characters, common traditional forms included). Rarer characters, which the old slices covered in part, use the system serif.
- Body text stays on the platform sans, as ADR 0032 decided.
