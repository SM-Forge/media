---
name: studio-ui
description: Use before building, changing or reviewing anything a person sees in the Studio (apps/studio/src/web, its CSS, dialogs, tables, phone or tablet layout, wording). Gives the brand, the layout rules and the checks that keep pages whole at every size.
---

# Work on the Studio's pages

The rules are in [docs/DESIGN.md](../../../docs/DESIGN.md). Read part 1 and 2 once, and part 3 each time. This is the order of work.

## Before

1. Name the pages, the states and the parts that the change touches. A shared part (`ui.tsx`, `sheet.tsx`, `styles.css`, all in `apps/studio/src/web`) touches every page
   that uses it: list them with `grep`.
2. Look for a part that already does it (DESIGN.md, part 2).
3. For a new or much changed page: say in two lines what folds, wraps or leaves first when the room gets small. If the owner has not seen
   the idea, make a clickable prototype first.

## While writing CSS

- `minmax(0, 1fr)`, `min-width: 0`, `flex-wrap: wrap`, and `overflow-wrap: anywhere` on what a person types: the four that prevent most faults.
  Never `anywhere` on our own labels and numbers: it breaks them (L6).
- Text beside a button: `flex: 1 1 240px` on the text.
- A side panel: only inside `@container (width >= …)`, and with a button that opens it when folded.
- A long title: the class `two-lines`, and `title` with all of it.
- Tokens only. Sizes only from the scale.
- Never repair a fault with `overflow: hidden`: it hides the fault and what is in it.

## Before the PR

Both browser runs need a Chrome (`npx remotion browser ensure` gets one). The layout test starts its own database and store in Docker.
To look at one page again and again, keep its Studio open: `LAYOUT_HOLD=<file>` with the command of step 2 writes there what
`check:phone` needs (`--web`, `--api`, `--now`) and the pages with hard content. Delete the file to end it.

1. `npm run check:css -w @media/studio`
2. The layout test, on the hard content of DESIGN.md, part 4, in every window:
   `npm run build && CHROME=<path> npx vitest run --project studio layout.test`. After a repair, add `LAYOUT_WRITE=1` once, to
   take the repaired faults off `apps/studio/test/layout/known.json`. Never to let a new one through.
3. Pictures of the changed pages, from that Studio, or a running development one:
   `npm run check:phone -w @media/studio -- --chrome <path> --only sideways,layout --pages <the pages> --sizes 390x844,768x1024,1440x900 --shots <folder outside the repo>`
4. Open the pictures at 390, 768 and 1440, in both themes, at a size where the words can be read. Not a reduced sheet.
5. Do the task once by hand: open, fill, get refused, correct, save. At 390 and at 768.
6. A repair gets a test that fails without it.
7. In the PR: what you looked at, at which sizes, and **what you did not look at**. "Everything works" is not a report.

## Reviewing somebody else's page

Look first, read the code after. For each finding: the page, the size, the rule (L1 to L17) and a picture. Say which states you did not see.
