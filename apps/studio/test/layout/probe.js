/* global layoutProbe, layoutMeasure, layoutKind, layoutName, document, getComputedStyle, innerHeight */
// What a person would call broken, measured in the page itself. Plain browser
// code without imports: evaluate this file in the page, then call
// layoutProbe(root). It returns { finding: ["where", …] }; {} means all is well.
// layoutMeasure(root) says for each element also by how many pixels it is wrong.
// The finding names are the ones of DESIGN.md, part 3. It scrolls each box to
// its end and back, and changes nothing else.

// Without a class of its own, an element is told by the box it is in. The shared
// rule for titles says nothing about where one is.
globalThis.layoutKind = (e) => {
  const own =
    typeof e.className === "string"
      ? e.className
          .trim()
          .split(/\s+/)
          .filter((name) => name !== "two-lines")
          .slice(0, 2)
          .join(".")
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

globalThis.layoutMeasure = (root = document.body) => {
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
  // The nearest box that cuts this element on an axis, and by how much. One lets
  // you reach it when it scrolls.
  const cutBy = (e, axis) => {
    const r = rect(e);
    if (css(e).position === "fixed") return null;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const o = css(p)[axis === "x" ? "overflowX" : "overflowY"];
      const b = rect(p);
      if (scrolls(o)) return null;
      const by =
        axis === "x"
          ? Math.max(r.right - b.right, b.left - r.left)
          : Math.max(r.bottom - b.bottom, b.top - r.top);
      if (hides(o) && by > 1.5) return { box: p, by: by - 1.5 };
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
  // Hit testing can round a scroll clip to a different pixel from its DOM rect.
  // At its edge, check whether scrolling can bring the control into view.
  const atScrollEdge = (e, top, y) => {
    for (let p = e.parentElement; p; p = p.parentElement) {
      if (!scrolls(css(p).overflowY) || p.contains(top)) continue;
      const b = rect(p);
      if (y - b.top < 1 || b.bottom - y < 1) return true;
    }
    return false;
  };
  const ellipsis = (e) =>
    css(e).textOverflow === "ellipsis" && hides(css(e).overflowX);
  const clamped = (e) => css(e).webkitLineClamp !== "none";
  const found = Object.fromEntries(
    Object.keys(layoutProbe.finds).map((k) => [k, new Map()]),
  );
  // `by`: how many pixels it is over its limit.
  const add = (finding, e, by, more = "") => {
    const was = found[finding].get(e);
    if (!was || was.by < by)
      found[finding].set(e, { where: name(e) + more, by });
  };

  for (const e of new Set([...controls, ...texts])) {
    const r = rect(e);
    if (r.width <= 1) continue;
    const out = Math.max(r.right - wide, -r.left) - 1;
    if (out > 0 && !inScroller(e)) add("outside", e, out);
    const x = ellipsis(e) ? null : cutBy(e, "x");
    if (x) add("cut", e, x.by, " by " + kind(x.box));
    const y = cutBy(e, "y");
    if (y && controls.includes(e))
      add("unreachable", e, y.by, " in " + kind(y.box));
    else if (y && !clamped(e.parentElement))
      add("halfline", e, y.by, " in " + kind(y.box));
  }
  for (const e of texts) {
    const r = rect(e);
    const words = e.textContent.trim();
    // A name with no room left: 0 to 3 letters of a longer text.
    if (words.length > 5 && r.width < 24 && css(e).display !== "contents") {
      add("gone", e, 24 - r.width, " " + Math.round(r.width) + "px");
      continue;
    }
    const n = lines(e);
    const narrow = parseFloat(css(e).fontSize) * 8.5 - r.width;
    // Five lines or more of under about 14 letters: text beside something that keeps its width.
    if (n >= 5 && narrow > 0)
      add(
        "strip",
        e,
        n > 5 ? narrow : 0,
        ` ${Math.round(r.width)}px, ${n} lines`,
      );
    const cut = e.scrollWidth - e.clientWidth - 1;
    if (
      ellipsis(e) &&
      cut > 0 &&
      !e.closest("[title]") &&
      !e.matches("select, input")
    )
      add("unnamed", e, cut);
    const low = e.scrollHeight - e.clientHeight - 3;
    if (
      hides(css(e).overflowY) &&
      !clamped(e) &&
      !ellipsis(e) &&
      low > 0 &&
      r.height > 1
    )
      add("halfline", e, low);
  }
  // Under something else, where a finger would land. A bar that stays in place
  // is only in the way of what one cannot scroll out from under it.
  const free = new Set();
  const underBar = new Map();
  const press = (these = controls) => {
    for (const e of these) {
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
      const over = (x) => {
        const top = document.elementFromPoint(x, y);
        const own =
          !top ||
          e.contains(top) ||
          top.contains(e) ||
          e.closest("label")?.contains(top);
        return own ? null : top;
      };
      const top = over(x);
      if (!top) {
        free.add(e);
        continue;
      }
      const step = Math.min(6, r.width / 4);
      const by = over(x - step) && over(x + step) ? 10 : 0;
      if (under(e, top) || atScrollEdge(e, top, y))
        underBar.set(e, { top, by });
      else add("covered", e, by, " by " + kind(top));
    }
  };
  // What shows of a text: its scroller hides the rest, so that is printed on nothing.
  const showing = (e, { left, right, top, bottom }) => {
    for (let p = e.parentElement; p; p = p.parentElement) {
      if (!scrolls(css(p).overflowY)) continue;
      const b = rect(p);
      [top, bottom] = [Math.max(top, b.top), Math.min(bottom, b.bottom)];
    }
    return { left, right, top, bottom, height: bottom - top };
  };
  // Two texts printed on each other.
  const overlap = () => {
    const boxes = texts
      .filter((e) => !ellipsis(e) && !hides(css(e).overflowX))
      .flatMap((e) => textRects(e).map((r) => ({ e, r })))
      .filter(
        ({ e, r }) => !away(e, r.left + r.width / 2, r.top + r.height / 2),
      )
      .map(({ e, r }) => ({ e, r: showing(e, r) }))
      .sort((a, b) => a.r.top - b.r.top);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const { e: a, r: p } = boxes[i],
          { e: b, r: q } = boxes[j];
        if (q.top >= p.bottom) break;
        if (a === b || a.contains(b) || b.contains(a) || under(a, b)) continue;
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left) - 4;
        const h =
          Math.min(p.bottom, q.bottom) -
          q.top -
          Math.min(p.height, q.height) * 0.45;
        if (w > 0 && h > 0)
          add("overprint", a, Math.min(w, h * 2), " on " + name(b));
      }
  };
  const tops = [document.scrollingElement, ...all].map((e) => [e, e.scrollTop]);
  press();
  overlap();
  // And what comes into sight in each box that scrolls.
  for (const box of [document.scrollingElement, ...all]) {
    const room = box.clientHeight;
    const most = box.scrollHeight - room;
    if (most < 2 || room < 40) continue;
    if (box !== document.scrollingElement && !scrolls(css(box).overflowY))
      continue;
    const was = box.scrollTop;
    for (let top = 0, i = 0; top < most; i++) {
      if (i === 80) throw new Error("Too long to read to its end");
      top = Math.min(most, top + room * 0.8);
      box.scrollTo({ top, behavior: "instant" });
      press();
      overlap();
    }
    box.scrollTo({ top: was, behavior: "instant" });
  }
  for (const [e, { top, by }] of underBar) {
    for (const block of ["start", "center", "end"]) {
      if (free.has(e)) break;
      e.scrollIntoView({ block, behavior: "instant" });
      press([e]);
    }
    if (!free.has(e)) add("covered", e, by, " by " + kind(top));
  }
  for (const [box, top] of tops) box.scrollTo({ top, behavior: "instant" });
  // Words, fields and buttons against the edge of their card or dialog.
  for (const box of all.filter((e) => e.matches(".card, .modal"))) {
    const b = rect(box);
    for (const e of [...texts, ...controls]) {
      if (!box.contains(e) || e === box) continue;
      if (e.closest(".card, .modal") !== box || inScroller(e)) continue;
      const own =
        ownText(e) && !controls.includes(e) ? textRects(e)[0] : rect(e);
      if (!own || own.width <= 1) continue;
      const row = controls.includes(e) && rect(e).width > b.width * 0.9;
      const gap = own.left - b.left;
      if (!row && gap < 7 && gap > -1) add("flush", e, 7 - gap);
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
    if (!t || t.top >= r.bottom || t.bottom <= r.top || t.left <= r.left)
      continue;
    const gap = t.left - r.right;
    if (gap < 2) add("glued", e.parentElement, gap < 1 ? 10 : 0);
  }
  return Object.fromEntries(
    Object.entries(found)
      .map(([k, v]) => [k, [...v.values()]])
      .filter(([, v]) => v.length),
  );
};
/** The same, only where: each place once. */
globalThis.layoutProbe = (root) =>
  Object.fromEntries(
    Object.entries(layoutMeasure(root)).map(([k, v]) => [
      k,
      [...new Set(v.map((f) => f.where))],
    ]),
  );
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
