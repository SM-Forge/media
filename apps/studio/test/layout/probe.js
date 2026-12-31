/* global layoutProbe, layoutKind, layoutName, document, getComputedStyle, innerHeight */
// What a person would call broken, measured in the page itself. Plain browser
// code without imports: evaluate this file in the page, then call
// layoutProbe(root). It returns { finding: ["where", …] }; {} means all is well.
// The finding names are the ones of DESIGN.md, part 3. It changes nothing.
// Without a class of its own, an element is told by the box it is in.
globalThis.layoutKind = (e) => {
  const own =
    typeof e.className === "string"
      ? e.className.trim().split(/\s+/).slice(0, 2).join(".")
      : "";
  if (own) return `${e.tagName.toLowerCase()}.${own}`;
  const box = e.parentElement?.closest("[class]");
  const its =
    typeof box?.className === "string"
      ? box.className.trim().split(/\s+/)[0]
      : "";
  return (its ? `.${its}>` : "") + e.tagName.toLowerCase();
};
globalThis.layoutName = (e) => {
  const t = (e.getAttribute("aria-label") ?? e.textContent ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 32);
  return (
    (e.closest(".sidebar") ? "menu " : "") +
    layoutKind(e) +
    (t ? ` "${t}"` : "")
  );
};

globalThis.layoutProbe = (root = document.body) => {
  const wide = document.documentElement.clientWidth;
  const rect = (e) => e.getBoundingClientRect();
  const css = (e) => getComputedStyle(e);
  const hides = (v) => v === "hidden" || v === "clip";
  const scrolls = (v) => v === "auto" || v === "scroll";
  // A film, a drawing or a scene cuts what leaves its frame: that is its design.
  const skip =
    ".sr-only, .skip-link, [aria-hidden=true], .screen, .scene-still, svg *, [data-layout-ok]";
  // Out of sight on purpose: a closed panel, or words for a screen reader.
  const shown = (e) =>
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const forReaders = (e) => {
    for (let p = e; p; p = p.parentElement)
      if (css(p).clipPath === "inset(50%)") return true;
    return false;
  };
  const all = [root, ...root.querySelectorAll("*")].filter(
    (e) => !e.closest(skip) && shown(e) && !forReaders(e),
  );
  const ownText = (e) =>
    [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
  const texts = all.filter(
    (e) => ownText(e) && !e.matches("option, script, style"),
  );
  const controls = all.filter((e) =>
    e.matches(
      "button, a[href], select, textarea, input, summary, [role=button], [role=slider]",
    ),
  );
  const kind = layoutKind,
    name = layoutName;
  // What stays in place while the page scrolls under it, like a phone's bar.
  const pinned = (e) => {
    for (let p = e; p; p = p.parentElement)
      if (css(p).position === "fixed" || css(p).position === "sticky") return p;
    return null;
  };
  // One scrolls and the other stays: they part when one scrolls.
  const under = (a, b) => pinned(a) !== pinned(b);
  const lines = (e) => {
    const range = document.createRange();
    const tops = new Set();
    for (const n of e.childNodes)
      if (n.nodeType === 3 && n.data.trim()) {
        range.selectNodeContents(n);
        for (const r of range.getClientRects())
          if (r.width > 1) tops.add(Math.round(r.top / 4));
      }
    return tops.size;
  };
  const textRects = (e) => {
    const range = document.createRange();
    return [...e.childNodes]
      .filter((n) => n.nodeType === 3 && n.data.trim())
      .flatMap(
        (n) => (range.selectNodeContents(n), [...range.getClientRects()]),
      )
      .filter((r) => r.width > 1);
  };
  // The nearest box that cuts this element on an axis; a box that scrolls lets one reach it.
  const cutBy = (e, axis) => {
    const r = rect(e);
    if (css(e).position === "fixed") return null;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const o = css(p)[axis === "x" ? "overflowX" : "overflowY"];
      const b = rect(p);
      if (scrolls(o)) return null;
      if (
        hides(o) &&
        (axis === "x"
          ? r.right > b.right + 1.5 || r.left < b.left - 1.5
          : r.bottom > b.bottom + 1.5 || r.top < b.top - 1.5)
      )
        return p;
      if (p === root) break;
    }
    return null;
  };
  const inScroller = (e) => {
    for (let p = e.parentElement; p; p = p.parentElement)
      if (scrolls(css(p).overflowX) && p.scrollWidth > p.clientWidth + 1)
        return true;
    return false;
  };
  // Scrolled away inside its own box: it is in reach, only not in sight now.
  const away = (e, x, y) => {
    for (let p = e.parentElement; p; p = p.parentElement) {
      const s = css(p),
        b = rect(p);
      if (
        (s.overflowX !== "visible" && (x < b.left || x > b.right)) ||
        (s.overflowY !== "visible" && (y < b.top || y > b.bottom))
      )
        return true;
    }
    return false;
  };
  const ellipsis = (e) =>
    css(e).textOverflow === "ellipsis" && hides(css(e).overflowX);
  const clamped = (e) => css(e).webkitLineClamp !== "none";
  const add = (list, e, more = "") => list.push(name(e) + more);
  const found = {
    outside: [],
    cut: [],
    gone: [],
    unreachable: [],
    strip: [],
    unnamed: [],
    halfline: [],
    covered: [],
    overprint: [],
    flush: [],
    glued: [],
  };

  for (const e of new Set([...controls, ...texts])) {
    const r = rect(e);
    if (r.width > 1 && (r.right > wide + 1 || r.left < -1) && !inScroller(e))
      add(found.outside, e);
    const cutter = ellipsis(e) ? null : cutBy(e, "x");
    if (cutter && r.width > 1) add(found.cut, e, " by " + kind(cutter));
    if (controls.includes(e) && r.width > 1) {
      const low = cutBy(e, "y");
      if (low) add(found.unreachable, e, " in " + kind(low));
    }
  }
  for (const e of texts) {
    const r = rect(e);
    const words = e.textContent.trim();
    // A name with no room left: 0 to 3 letters of a longer text.
    if (words.length > 5 && r.width < 24 && css(e).display !== "contents") {
      add(found.gone, e, " " + Math.round(r.width) + "px");
      continue;
    }
    const n = lines(e);
    const size = parseFloat(css(e).fontSize);
    // Five lines or more of under about 14 letters: text beside something that keeps its width.
    if (n >= 5 && r.width < size * 8.5)
      add(found.strip, e, ` ${Math.round(r.width)}px, ${n} lines`);
    if (
      ellipsis(e) &&
      e.scrollWidth > e.clientWidth + 1 &&
      !e.closest("[title]") &&
      !e.matches("select, input")
    )
      add(found.unnamed, e);
    if (
      hides(css(e).overflowY) &&
      !clamped(e) &&
      !ellipsis(e) &&
      e.scrollHeight > e.clientHeight + 3 &&
      r.height > 1
    )
      add(found.halfline, e);
  }
  // Under something else, where a finger would land.
  for (const e of controls) {
    const r = rect(e);
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    if (
      r.width < 2 ||
      x < 0 ||
      y < 0 ||
      x >= wide ||
      y >= innerHeight ||
      e.disabled ||
      css(e).pointerEvents === "none" ||
      away(e, x, y)
    )
      continue;
    const top = document.elementFromPoint(x, y);
    if (
      top &&
      top !== e &&
      !e.contains(top) &&
      !top.contains(e) &&
      !e.closest("label")?.contains(top) &&
      !under(e, top)
    )
      add(found.covered, e, " by " + kind(top));
  }
  // Two texts printed on each other.
  const boxes = texts
    .filter((e) => !ellipsis(e) && !hides(css(e).overflowX))
    .flatMap((e) => textRects(e).map((r) => ({ e, r })))
    .filter(({ e, r }) => !away(e, r.left + r.width / 2, r.top + r.height / 2));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const { e: a, r: p } = boxes[i],
        { e: b, r: q } = boxes[j];
      if (a === b || a.contains(b) || b.contains(a) || under(a, b)) continue;
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 4 && h > Math.min(p.height, q.height) * 0.45)
        add(found.overprint, a, " on " + name(b));
    }
  // Words, fields and buttons against the edge of their card or dialog.
  for (const box of all.filter((e) => e.matches(".card, .modal"))) {
    const b = rect(box);
    for (const e of [...texts, ...controls]) {
      if (
        !box.contains(e) ||
        e === box ||
        e.closest(".card, .modal") !== box ||
        inScroller(e)
      )
        continue;
      const own =
        ownText(e) && !controls.includes(e) ? textRects(e)[0] : rect(e);
      const row = controls.includes(e) && rect(e).width > b.width * 0.9;
      if (
        own &&
        own.width > 1 &&
        !row &&
        own.left - b.left < 7 &&
        own.left - b.left > -1
      )
        add(found.flush, e);
    }
  }
  // An icon against its word.
  for (const e of all.filter((e) => e.matches("svg.icon, .platform-icon"))) {
    const n = e.nextSibling;
    if (!n || !(n.textContent ?? "").trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const t = range.getClientRects()[0],
      r = rect(e);
    if (
      t &&
      t.top < r.bottom &&
      t.bottom > r.top &&
      t.left - r.right < 2 &&
      t.left > r.left
    )
      add(found.glued, e.parentElement);
  }
  return Object.fromEntries(
    Object.entries(found)
      .map(([k, v]) => [k, [...new Set(v)]])
      .filter(([, v]) => v.length),
  );
};
// Every finding by name, for whoever wants all of them.
layoutProbe.finds = {
  outside: 1,
  cut: 1,
  gone: 1,
  unreachable: 1,
  strip: 1,
  unnamed: 1,
  halfline: 1,
  covered: 1,
  overprint: 1,
  flush: 1,
  glued: 1,
};
