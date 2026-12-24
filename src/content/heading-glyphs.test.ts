import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { headingGlyphGroups } from "./heading-glyphs";

const css = fs.readFileSync(
  path.join(process.cwd(), "src/app/fonts/noto-serif-sc/index.css"),
  "utf8",
);
const faces = [...css.matchAll(/url\("\.\/([\w-]+)\.woff2"\)[^}]*?unicode-range:\s*([^;]+);/g)].map(
  ([, name, range]) => ({ name, range }),
);

function codePoints(range: string): Set<number> {
  const out = new Set<number>();
  for (const part of range.split(",")) {
    const [from, to = from] = part.trim().slice("U+".length).split("-");
    for (let cp = parseInt(from, 16); cp <= parseInt(to, 16); cp++) out.add(cp);
  }
  return out;
}

test("the heading font has every character our Chinese headings use", () => {
  const covered = new Set(
    faces.filter((f) => !f.name.startsWith("rest-")).flatMap((f) => [...codePoints(f.range)]),
  );
  const missing = headingGlyphGroups()
    .flatMap((group) => [...group.glyphs])
    .filter((glyph) => !covered.has(glyph.codePointAt(0)!));
  // Not empty? Run `bun run content:fonts` and commit src/app/fonts/.
  expect(missing).toEqual([]);
});

test("the whole-font files come first, so browsers try them last", () => {
  const lastRest = faces.findLastIndex((f) => f.name.startsWith("rest-"));
  expect(lastRest).toBeGreaterThan(0);
  expect(faces.slice(lastRest + 1).map((f) => f.name)).toEqual(
    headingGlyphGroups().map((group) => group.name),
  );
});
