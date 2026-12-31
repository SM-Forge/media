# DESIGN.md: how the Studio looks, and how it stays whole

For every person and agent that touches `apps/studio/src/web` (PRD FR-UI-12, FR-UI-13). It says what the brand is (part 1), what a page is built
of (part 2), and the layout rules (part 3). The rules come from the layout audit of 31 December 2026: 675
states tested, 54 faults. The numbers in brackets are those faults. [design-guide.html](design-guide.html) shows right and wrong side by side.

**The one idea:** the content comes first, at every size. When room runs out, panels fold, buttons go to the next
line and columns leave, in that order. The title, the main button and Stop never leave.

## 1. Brand

- **Character:** a quiet workshop. Videos bring the colour; the Studio is black, white and grey, with one amber
  light for what needs the owner.
- **Name:** SM Forge Media, from one place in the code (FR-UI-10):
  `PRODUCT_NAME` in `packages/schema/src/product.ts`.
- **Logo:** [favicon.svg](../apps/studio/public/favicon.svg): a play sign in a rounded tile, with an amber dot. Don't recolour it, drop the dot or
  put it in a circle. Keep a quarter of its size free around it.
- **Colours:** only the tokens at the top of [styles.css](../apps/studio/src/web/styles.css), in both themes. Never a colour value in a new rule.

| Token                                       | For                                                                                                 |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `--bg`, `--bg-1` to `--bg-4`, `--bg-pop`    | page; cards and bars; fields and buttons; hover; dialogs                                            |
| `--fg`, `--fg-2`, `--fg-3`                  | titles and text; text that explains; small notes                                                    |
| `--line`, `--line-2`, `--line-3`            | between rows; around cards and controls; hover                                                      |
| `--accent`                                  | amber marks: it needs the owner. **Never for words:** on the light page it has only 3.3 to 1        |
| `--accent-text`                             | amber words                                                                                         |
| `--green`, `--red`, `--blue`, `--orange`    | done or online; failed, stop, delete; running; careful                                              |
| `--red-solid`, `--violet`                   | a solid red button or badge; a second mark beside the others                                        |
| `--on-accent`, `--on-fg`, `--primary-hover` | words on amber; words on the main button; the main button on hover                                  |
| `--ink`, `--scrim`, `--shadow-pop`          | the base of the lines and of see-through greys; the veil behind a dialog; the shadow of what floats |

A colour never speaks alone: a word or an icon says the same.

- **Exempt from the tokens:** films, scenes and covers. They keep the channel's own colours, and no rule of the Studio may
  reach into them (30): write `.card pre`, never a bare `pre`.
- **Type:** Inter to read, JetBrains Mono for hours, lengths and code. `--font` and `--mono`. Sizes: 11, 12, 13,
  14, 15, 16, 18, 22, 26 px, no others. On a phone: text 12 or more, fields 16 or more. Titles 600, buttons 500.
- **Space:** 4, 8, 12, 16, 24, 32 px. **Corners:** `--r-1` (5) for labels, `--r-2` (7) for controls, `--r-3` (10) for cards.
- **Motion:** 0.12 to 0.24 s with `--ease`. It explains a change; it does not decorate.
- **Words:** short, everyday sentences. A button says what it does ("Post it Friday at 18:00"). One name for one thing, from
  `labels.ts`. An error says what happened and what to do now.

## 2. Parts: use these, don't build another

| Need                               | Part                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Title of a page with its buttons   | `PageHead` (`ui.tsx`)                                                                                                |
| A form or a task in a box          | `Sheet` (`sheet.tsx`): head and buttons stay, the content scrolls                                                    |
| Why a form was refused             | `Problems` for the Studio's answer, `Refusal` for the form's own (`refusal.tsx`): they do all that L8 asks           |
| A yes or no before something final | `useUi().confirm` (`ui.tsx`)                                                                                         |
| A few choices in sight             | `Segmented` (`ui.tsx`)                                                                                               |
| Panels at the sides of a page      | `useSidePanels`, `PanelButton`, `PanelOver` (`side-panels.tsx`): beside the page from 1280 px, over it below that    |
| The calendar: a list, or a week    | `useFit` (`calendar-room.ts`) says which one has the room; the list is `DayList` (`phone-calendar.tsx`)              |
| Loading, empty, error              | `QueryState` (`status.tsx`), `Skeleton` (`skeleton.tsx`), `EmptyState` (`ui.tsx`)                                    |
| A platform                         | `PlatformIcon`, or `PlatformName` with its name beside it (`platform-icon.tsx`)                                      |
| The status of a step               | `stepState` and `STEP_STATE_LABELS` (`labels.ts`), never `step.status` itself                                        |
| Phone or not                       | `usePhone()` for other markup, `phone/*.css` or `@media (--phone)` for other looks; `phone-media.ts` says what it is |

The files are in [apps/studio/src/web](../apps/studio/src/web). A part that does not fit is repaired in its own file, so that every page gets the repair. No copy with a small difference.

## 3. Layout rules

Each rule names the finding of [probe.js](../apps/studio/test/layout/probe.js) that catches it in an open page, and
"CSS:" the rule of `check:css` that catches it in the style sheets. "By eye" means no check can.

**L1. The middle of a page keeps 480 px, or the side panels fold.** No fixed column of 200 px or more outside a `@container`
rule. Count what is left: window minus menu (236) minus panels. A folded panel always has a button in sight that opens it.
(1, 2, 3, 9, 12, 32) _Finding: gone, cut; CSS: side-panel_

**L2. Nothing widens its box.** Write `minmax(0, 1fr)`, never `1fr`. Children of a grid or flex row get `min-width: 0`. A select,
a picture or a player gets `max-width: 100%`. (18, 19, 24, 27, 31) _Finding: outside, cut; CSS: grid-1fr_

**L3. Rows of buttons wrap, and so does a button.** `flex-wrap: wrap` on every row of actions. A button that carries a name may
take two lines (`min-height`, not `height`). The main button never stands alone on a line: when four don't fit, they become two and
two. (6, 13, 16, 28, 38, 52) _Finding: cut, outside; CSS: nowrap-alone_

**L4. Text beside a control keeps 240 px, or the control goes below.** `flex: 1 1 240px` on the text and `flex-wrap: wrap` on the
row do it at every size, without a breakpoint. (17, 26, 34, 35, 36, 39, 40, 46) _Finding: strip_

**L5. A title is always readable.** In a list it is the last thing to shrink and never under 160 px. Two lines first, then "…", with the whole
text in `title`. The class `two-lines` does it, and only that one. Limit by lines, never by a height in pixels. Try two titles that differ only at the end.
(4, 29, 33, 43, 45) _Finding: gone, unnamed, halfline_

**L6. Whatever a person types can be one word of 60 letters.** The page has `overflow-wrap: break-word`: such a word breaks, and a short word
or a number stays whole, because its box is never narrower than it. `anywhere` lets a box be one letter wide. Only what holds the words of a person
has it: sentences, titles, and the names in the list under "A sentence" in `styles.css`, which a new place for a name joins. (21, 22) _Finding: cut,
outside; short words and numbers by `WORDS_HOLD` of the layout test_

**L7. A table scrolls in its own box, or becomes a list when its room is under 640 px.** The first column (what it is) and the last (what one can
do) stay in sight. (7, 14, 15) _Finding: cut, outside, overprint_

**L8. A dialog keeps its title, its Close and its buttons in sight.** Use `Sheet`. After a refusal the reason is scrolled into view,
gets the focus and stands beside the field it is about, which is marked: `Refusal` and `Problems` do it. (23, 48) _Finding: unreachable; the refusal by eye_

**L9. Every action exists at every size.** Hiding a button on a phone needs another way to do the same, named in the PR. Two things one can press
never overlap. (8, 25) _Finding: covered; a missing action by a test_

**L10. Height is a size too.** Look at 1366 × 650 and 844 × 390. What does not fit scrolls; "Stop everything" and the main button stay.
(5) _Finding: unreachable_

**L11. Numbers grow.** No fixed width for a number. Try 9,999,999. (20) _Finding: overprint_

**L12. Space is part of the design.** 16 px inside a card or dialog, 12 to 16 between blocks, 8 between buttons, 6 between an icon and its word, and those two
stay on one line. A picture has a size of its own in every layout. Things that belong together stand together.
(10, 37, 41, 42, 47, 50) _Finding: flush, glued; the rest by eye_

**L13. A message never covers what is needed next:** the title, the Close or the main button of an open form. A dialog leaves the messages their room (`--messages`), and shows the newest only. (53) _Finding: covered_

**L14. The phone layout is for a phone, however it is held.** Turning it keeps the layout, the place on the page and the typed text. On its side
(`phone/sideways.css`) bars take 45 px at most, and what stood above each other stands side by side. A loading page has the shape of the page that
comes: a part with other markup on a phone has another shape there too (`skeleton.tsx`). (11, 49) _By a test (`--turn`, `--loading`); the shape by eye_

**L15. Both themes, always.** Look at each new page in dark and light. (30) _CSS: colour; the rest by eye_

**L16. With reduced motion, a still picture that says the same.** Stopping an animation must not pile its parts on one spot. (44) _Finding:
overprint, with reduced motion on_

**L17. The page tells the truth.** A mark follows the state: a rejected video waits for nobody. People see words, never raw data. (51, 54) _By a test_

## 4. The sizes and the hard content

**Windows:** 360 × 640, 390 × 844, 844 × 390, 667 × 375, 844 × 390 with a mouse (`844x390@mouse`), 768 × 1024, 1024 × 768, 1180 × 820, 1280 × 720, 1366 × 650, 1440 × 900, 1920 × 1080.
CSS asks for a window by its name, from `phone-media.ts`: `(--phone)`, `(--computer)`, `(--folds)` (768 to 1280) and `(--sideways)`. Everything else asks its own room with `@container`.

**Content** that every page must survive, all at once:

- channel names of 60 letters, and four channels; a title of 120 letters; one word of 60 letters without a space; a web address;
- two titles with the same first 40 letters; all four platforms; numbers of seven digits;
- the longest status ("Storyboard and voice: waiting for you"); none, one and 40 things in a list;
- loading, empty, failed, and refused after pressing the button.

## 5. Done means

1. `npm run check:css -w @media/studio` passes: nothing new, and what was repaired is taken off
   `apps/studio/test/layout/known-css.json`.
2. The browser check is clean on the changed pages, at the sizes above, with the hard content
   ([layout.test.ts](../apps/studio/test/layout/layout.test.ts)). Its list of known faults,
   `apps/studio/test/layout/known.json`, only gets shorter.
3. Somebody opened the pictures at 390, 768 and 1440, in both themes, and says so in the PR. A check that is quiet is not proof: it can't
   see what is ugly.
4. The PR says what was not looked at.

**Exceptions:** `data-layout-ok="<why>"` on the element switches the browser check off there. It needs the reason, and the PR names it.
