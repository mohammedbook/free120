(() => {
  const STORAGE_KEY = "free120_nbme_state_v1";

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const blockLabel = $("blockLabel");
  const counterText = $("counterText");
  const labBtn = $("labBtn");
  const reviewBtn = $("reviewBtn");
  const contentEl = $("content");
  const stemImgWrap = $("stemImgWrap");
  const stemImg = $("stemImg");
  const stemZone = $("stemZone");
  const choiceHeaders = $("choiceHeaders");
  const choicesZone = $("choicesZone");
  const statusBox = $("statusBox");
  const explSection = $("explSection");
  const correctBanner = $("correctBanner");
  const explZone = $("explZone");
  const prevBtn = $("prevBtn");
  const nextBtn = $("nextBtn");
  const starBtn = $("starBtn");
  const starIcon = $("starIcon");
  const missedBtn = $("missedBtn");
  const doneBtn = $("doneBtn");
  const doneLabel = $("doneLabel");

  const hlBar = $("hlBar");
  const hlSwatches = hlBar ? Array.from(hlBar.querySelectorAll(".hl-swatch")) : [];
  const hlRemoveBtn = $("hlRemoveBtn");
  const hlCancelBtn = $("hlCancelBtn");

  const drawerBackdrop = $("drawerBackdrop");
  const drawer = $("drawer");
  const drawerClose = $("drawerClose");
  const drawerProgress = $("drawerProgress");
  const drawerFilters = $("drawerFilters");
  const starCountEl = $("starCount");
  const missedCountEl = $("missedCount");
  const blockTabs = $("blockTabs");
  const itemGrid = $("itemGrid");
  const quizModeToggle = $("quizModeToggle");
  const exportBtn = $("exportBtn");
  const importBtn = $("importBtn");
  const importFile = $("importFile");

  const labBackdrop = $("labBackdrop");
  const labModal = $("labModal");
  const labClose = $("labClose");
  const labSearch = $("labSearch");
  const labTabs = $("labTabs");
  const labColTitle = $("labColTitle");
  const labBody = $("labBody");

  const lightbox = $("lightbox");
  const lightboxImg = $("lightboxImg");
  const lightboxClose = $("lightboxClose");
  const toastEl = $("toast");

  let questions = [];
  let labsData = [];
  let activeLabTab = "serum";
  let drawerBlock = 1;
  let drawerFilter = "all"; // "all" | "starred" | "missed"
  let pendingSelection = null; // { zone, start, end }
  let activeMarkToRemove = null; // { zone, index }
  let selTimer = null;
  let scrollTimer = null;
  let toastTimer = null;

  // Persistent state
  let state = {
    block: 1,
    qnum: 1,
    scrollY: 0,
    quizMode: false,
    answers: {},     // { [qid]: "A" }
    reviewed: {},    // { [qid]: true }
    starred: {},     // { [qid]: true }
    missed: {},      // { [qid]: true } — marked as got incorrect on actual Free 120
    highlights: {},  // { [qid]: { stem: [[s,e,c],...], expl: [[s,e,c],...] } }
  };

  const VALID_COLORS = new Set(["y", "g", "b", "p"]);
  const QID_RE = /^b[1-6]q([1-9]|1[0-9]|20)$/;
  const ANS_RE = /^[A-H]$/;
  const MAX_BACKUP_BYTES = 512 * 1024;

  function sanitizeFlagMap(obj) {
    const out = {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
      if (QID_RE.test(k) && v === true) out[k] = true;
    }
    return out;
  }

  function sanitizeState(raw) {
    const clean = {
      block: 1,
      qnum: 1,
      scrollY: 0,
      quizMode: false,
      answers: {},
      reviewed: {},
      starred: {},
      missed: {},
      highlights: {},
    };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;

    const b = Number(raw.block);
    const q = Number(raw.qnum);
    if (Number.isInteger(b) && b >= 1 && b <= 6) clean.block = b;
    if (Number.isInteger(q) && q >= 1 && q <= 20) clean.qnum = q;
    const sy = Number(raw.scrollY);
    if (Number.isFinite(sy) && sy >= 0 && sy < 100000) clean.scrollY = Math.round(sy);
    clean.quizMode = Boolean(raw.quizMode);

    if (raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)) {
      for (const [k, v] of Object.entries(raw.answers)) {
        if (QID_RE.test(k) && typeof v === "string" && ANS_RE.test(v)) {
          clean.answers[k] = v;
        }
      }
    }

    clean.reviewed = sanitizeFlagMap(raw.reviewed);
    clean.starred = sanitizeFlagMap(raw.starred);
    clean.missed = sanitizeFlagMap(raw.missed);

    if (raw.highlights && typeof raw.highlights === "object" && !Array.isArray(raw.highlights)) {
      for (const [k, v] of Object.entries(raw.highlights)) {
        if (!QID_RE.test(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
        const stem = normalizeRanges(Array.isArray(v.stem) ? v.stem.slice(0, 200) : []);
        const expl = normalizeRanges(Array.isArray(v.expl) ? v.expl.slice(0, 200) : []);
        if (stem.length || expl.length) {
          clean.highlights[k] = { stem, expl };
        }
      }
    }
    return clean;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      state = sanitizeState(JSON.parse(raw));
    } catch (_) {
      // Ignore corrupt localStorage
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      showToast("Storage full — export backup");
    }
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2000);
  }

  function getCurrentQuestion() {
    return questions.find((q) => q.block === state.block && q.qnum === state.qnum) || questions[0];
  }

  function getIndex(q) {
    return questions.findIndex((item) => item.id === q.id);
  }

  // ---------- Highlighting Engine (Text-Offset Anchored, Multi-Color) ----------
  function getZoneElement(zoneName) {
    return zoneName === "stem" ? stemZone : explZone;
  }

  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return [];
    const cleaned = [];
    for (const r of ranges) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const s = Math.max(0, Number(r[0]));
      const e = Number(r[1]);
      if (!(e > s)) continue;
      const c = VALID_COLORS.has(r[2]) ? r[2] : "y";
      cleaned.push([s, e, c]);
    }
    cleaned.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    // Merge adjacent/overlapping ranges of the same color
    const out = [];
    for (const [s, e, c] of cleaned) {
      if (out.length && out[out.length - 1][2] === c && s <= out[out.length - 1][1]) {
        out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
      } else {
        out.push([s, e, c]);
      }
    }
    return out;
  }

  function addColoredRange(existing, ns, ne, nc) {
    const base = normalizeRanges(existing);
    const trimmed = [];
    for (const [s, e, c] of base) {
      if (e <= ns || s >= ne) {
        trimmed.push([s, e, c]);
      } else {
        // New highlight overwrites overlapping portion cleanly
        if (s < ns) trimmed.push([s, ns, c]);
        if (e > ne) trimmed.push([ne, e, c]);
      }
    }
    trimmed.push([ns, ne, nc]);
    return normalizeRanges(trimmed);
  }

  function getTextOffsetInContainer(container, targetNode, targetOffset) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    let offset = 0;
    let node;
    while ((node = walker.nextNode())) {
      if (node === targetNode) {
        return offset + targetOffset;
      }
      offset += node.nodeValue.length;
    }
    if (container.contains(targetNode)) {
      const range = document.createRange();
      range.setStart(container, 0);
      range.setEnd(targetNode, targetOffset);
      return range.toString().length;
    }
    return -1;
  }

  function applyHighlightsToZone(zoneName, ranges) {
    const container = getZoneElement(zoneName);
    const merged = normalizeRanges(ranges || []);
    if (!merged.length) return;

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let pos = 0;
    let n;
    while ((n = walker.nextNode())) {
      const len = n.nodeValue.length;
      if (len > 0) {
        textNodes.push({ node: n, start: pos, end: pos + len });
        pos += len;
      }
    }

    for (let i = textNodes.length - 1; i >= 0; i--) {
      const tn = textNodes[i];
      const overlaps = [];
      for (let rIdx = 0; rIdx < merged.length; rIdx++) {
        const [rs, re, rc] = merged[rIdx];
        const s = Math.max(rs, tn.start);
        const e = Math.min(re, tn.end);
        if (e > s) {
          overlaps.push({ localStart: s - tn.start, localEnd: e - tn.start, rangeIdx: rIdx, color: rc });
        }
      }
      if (!overlaps.length) continue;

      const frag = document.createDocumentFragment();
      const text = tn.node.nodeValue;
      let cursor = 0;
      for (const ov of overlaps) {
        if (ov.localStart > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, ov.localStart)));
        }
        const mark = document.createElement("mark");
        mark.className = `hl hl-${ov.color}`;
        mark.dataset.zone = zoneName;
        mark.dataset.hlIdx = String(ov.rangeIdx);
        mark.dataset.hlColor = ov.color;
        mark.textContent = text.slice(ov.localStart, ov.localEnd);
        frag.appendChild(mark);
        cursor = ov.localEnd;
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      tn.node.parentNode.replaceChild(frag, tn.node);
    }
  }

  function hideHlBar() {
    hlBar.classList.add("hidden");
    hlRemoveBtn.classList.add("hidden");
    hlSwatches.forEach((b) => b.classList.remove("active"));
    pendingSelection = null;
    activeMarkToRemove = null;
    document.querySelectorAll("mark.hl.hl-focus").forEach((m) => m.classList.remove("hl-focus"));
  }

  function checkSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      if (!activeMarkToRemove) hideHlBar();
      return;
    }
    const text = sel.toString();
    if (!text || !text.trim()) {
      if (!activeMarkToRemove) hideHlBar();
      return;
    }

    const range = sel.getRangeAt(0);
    let zoneEl = null;
    for (const candidate of [stemZone, explZone]) {
      if (candidate.contains(range.startContainer) && candidate.contains(range.endContainer)) {
        zoneEl = candidate;
        break;
      }
    }
    if (!zoneEl) {
      if (!activeMarkToRemove) hideHlBar();
      return;
    }

    const start = getTextOffsetInContainer(zoneEl, range.startContainer, range.startOffset);
    const end = getTextOffsetInContainer(zoneEl, range.endContainer, range.endOffset);
    if (start < 0 || end <= start) return;

    activeMarkToRemove = null;
    document.querySelectorAll("mark.hl.hl-focus").forEach((m) => m.classList.remove("hl-focus"));
    pendingSelection = { zone: zoneEl.dataset.hlZone, start, end };
    hlSwatches.forEach((b) => b.classList.remove("active"));
    hlRemoveBtn.classList.add("hidden");
    hlBar.classList.remove("hidden");
  }

  function applyHighlightColor(color) {
    const q = getCurrentQuestion();
    if (!q) return;

    // Re-color an existing tapped highlight
    if (activeMarkToRemove) {
      const { zone, index } = activeMarkToRemove;
      const qhl = state.highlights[q.id];
      if (qhl && Array.isArray(qhl[zone])) {
        const list = normalizeRanges(qhl[zone]);
        if (list[index]) {
          list[index][2] = color;
          qhl[zone] = normalizeRanges(list);
          saveState();
        }
      }
      hideHlBar();
      renderZonesOnly(q);
      return;
    }

    // Create a new highlight from current text selection
    if (!pendingSelection) return;
    const { zone, start, end } = pendingSelection;
    if (!state.highlights[q.id]) {
      state.highlights[q.id] = { stem: [], expl: [] };
    }
    state.highlights[q.id][zone] = addColoredRange(state.highlights[q.id][zone] || [], start, end, color);
    saveState();

    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    hideHlBar();
    renderZonesOnly(q);
  }

  function removeActiveHighlight() {
    const q = getCurrentQuestion();
    if (!q || !activeMarkToRemove) return;
    const { zone, index } = activeMarkToRemove;
    const qhl = state.highlights[q.id];
    if (qhl && Array.isArray(qhl[zone])) {
      const list = normalizeRanges(qhl[zone]);
      list.splice(index, 1);
      qhl[zone] = list;
      if (!qhl.stem?.length && !qhl.expl?.length) {
        delete state.highlights[q.id];
      }
      saveState();
    }
    hideHlBar();
    renderZonesOnly(q);
  }

  // ---------- Render Question ----------
  function buildExplanationInnerHtml(q) {
    let html = "";
    if (q.takeawayHtml) {
      html += `<div class="expl-subhead expl-subhead-first">Key Takeaway</div><div class="takeaway-box">${q.takeawayHtml}</div>`;
    }
    if (q.explanationHtml) {
      // Extract any explanation images so they appear right after Key Takeaway and before Explanation text
      const tmp = document.createElement("div");
      tmp.innerHTML = q.explanationHtml;
      const imgs = Array.from(tmp.querySelectorAll("img"));
      let mediaHtml = "";
      if (imgs.length) {
        mediaHtml = imgs
          .map((img) => {
            const parent = img.parentElement;
            const out = img.outerHTML;
            img.remove();
            if (parent && parent !== tmp && !parent.textContent.trim() && !parent.querySelector("img")) {
              parent.remove();
            }
            return out;
          })
          .join("");
      }
      if (mediaHtml) {
        html += `<div class="expl-media">${mediaHtml}</div>`;
      }
      html += `<div class="expl-subhead">Explanation</div>${tmp.innerHTML}`;
    }
    if (q.wrongChoices && q.wrongChoices.length) {
      html += `<div class="expl-subhead">Why the Other Choices Are Wrong</div>`;
      html += q.wrongChoices.map((w) => `<div class="wrong-item">${w.html}</div>`).join("");
    }
    return html;
  }

  function renderZonesOnly(q) {
    const prevScroll = contentEl.scrollTop;
    stemZone.innerHTML = q.stemHtml;
    explZone.innerHTML = buildExplanationInnerHtml(q);

    const qhl = state.highlights[q.id];
    if (qhl) {
      if (qhl.stem && qhl.stem.length) applyHighlightsToZone("stem", qhl.stem);
      if (qhl.expl && qhl.expl.length) applyHighlightsToZone("expl", qhl.expl);
    }

    // Bind lightbox zoom to explanation diagrams
    explZone.querySelectorAll("img").forEach((img) => {
      img.addEventListener("click", () => openLightbox(img.src, img.alt));
    });
    contentEl.scrollTop = prevScroll;
  }

  function renderQuestion(restoreScroll = false) {
    const q = getCurrentQuestion();
    if (!q) return;

    hideHlBar();

    // Header
    blockLabel.textContent = `Block ${q.block}`;
    counterText.textContent = `${q.qnum} of 20`;

    // Clinical image
    if (q.stemImage) {
      stemImg.src = q.stemImage;
      stemImgWrap.classList.remove("hidden");
    } else {
      stemImg.removeAttribute("src");
      stemImgWrap.classList.add("hidden");
    }

    // Stem + Explanation text + persisted highlights
    renderZonesOnly(q);

    // Reveal logic: in Review mode (default) always revealed; in Quiz mode revealed once an option is tapped
    const userAns = state.answers[q.id] || "";
    const revealed = !state.quizMode || Boolean(userAns);

    // Tabular choice column headers
    if (q.choiceHeaders && q.choiceHeaders.length) {
      const colCls = `cols-${Math.min(5, Math.max(2, q.choiceHeaders.length))}`;
      choiceHeaders.className = `choice-headers ${colCls}`;
      choiceHeaders.innerHTML = q.choiceHeaders.map((h) => `<span>${h}</span>`).join("");
    } else {
      choiceHeaders.className = "choice-headers hidden";
      choiceHeaders.innerHTML = "";
    }

    // Render options
    choicesZone.innerHTML = "";
    for (const ch of q.choices) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice-btn";
      const isCorrect = ch.letter === q.correct;
      const isSelected = ch.letter === userAns;

      if (revealed) {
        btn.classList.add(isCorrect ? "is-correct" : "is-wrong");
      }
      if (isSelected) {
        btn.classList.add("is-selected");
      }

      const radio = `<span class="choice-radio" aria-hidden="true"></span>`;
      const letter = `<span class="choice-letter">${ch.letter}</span>`;
      const badge = isSelected ? `<span class="your-badge">YOUR ANSWER</span>` : "";

      let bodyHtml = "";
      if (ch.cols && ch.cols.length) {
        const colCls = `cols-${Math.min(5, Math.max(2, ch.cols.length))}`;
        const colsInner = ch.cols.map((v) => `<span>${v}</span>`).join("");
        bodyHtml = `<span class="choice-body">${badge}<span class="choice-cols ${colCls}">${colsInner}</span></span>`;
      } else {
        bodyHtml = `<span class="choice-body">${badge}<span class="choice-text">${ch.html || ch.text}</span></span>`;
      }

      btn.innerHTML = `${radio}${letter}${bodyHtml}`;
      btn.addEventListener("click", () => {
        const prevY = contentEl.scrollTop;
        if (state.answers[q.id] === ch.letter) {
          delete state.answers[q.id];
        } else {
          state.answers[q.id] = ch.letter;
          state.reviewed[q.id] = true;
        }
        state.scrollY = Math.round(prevY);
        saveState();
        renderQuestion(true);
      });
      choicesZone.appendChild(btn);
    }

    // Status box (Correct / Incorrect) when user tapped an answer
    if (userAns && revealed) {
      const ok = userAns === q.correct;
      statusBox.textContent = ok ? "Correct" : "Incorrect";
      statusBox.className = `status-box ${ok ? "ok" : "bad"}`;
    } else {
      statusBox.className = "status-box hidden";
      statusBox.textContent = "";
    }

    // Explanation visibility
    if (revealed) {
      explSection.classList.remove("hidden");
      correctBanner.innerHTML = `Correct Answer: <span class="ans-letter">${q.correct}.</span> ${escapeHtml(q.correctText || "")}`;
    } else {
      explSection.classList.add("hidden");
    }

    // Bottom navigation & Star / Missed / Reviewed toggles
    const idx = getIndex(q);
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx >= questions.length - 1;
    nextBtn.textContent = q.qnum === 20 && q.block < 6 ? "Blk →" : "Next";
    prevBtn.textContent = q.qnum === 1 && q.block > 1 ? "← Blk" : "Prev";

    const isStarred = Boolean(state.starred[q.id]);
    if (starBtn && starIcon) {
      starBtn.classList.toggle("is-starred", isStarred);
      starBtn.setAttribute("aria-pressed", String(isStarred));
      starIcon.textContent = isStarred ? "\u2605" : "\u2606";
    }

    const isMissed = Boolean(state.missed[q.id]);
    if (missedBtn) {
      missedBtn.classList.toggle("is-missed", isMissed);
      missedBtn.setAttribute("aria-pressed", String(isMissed));
    }

    const isDone = Boolean(state.reviewed[q.id]);
    doneBtn.classList.toggle("is-done", isDone);
    doneBtn.setAttribute("aria-pressed", String(isDone));
    doneLabel.textContent = "Done";

    if (restoreScroll) {
      requestAnimationFrame(() => {
        contentEl.scrollTop = state.scrollY || 0;
      });
    } else {
      contentEl.scrollTop = 0;
      state.scrollY = 0;
      saveState();
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function navigateTo(block, qnum, autoMarkCurrent = false) {
    if (autoMarkCurrent) {
      const cur = getCurrentQuestion();
      if (cur) state.reviewed[cur.id] = true;
    }
    state.block = block;
    state.qnum = qnum;
    state.scrollY = 0;
    saveState();
    renderQuestion(false);
  }

  function stepQuestion(delta) {
    const cur = getCurrentQuestion();
    const idx = getIndex(cur);
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= questions.length) return;
    // Moving forward automatically marks the current question reviewed
    if (delta > 0 && cur) {
      state.reviewed[cur.id] = true;
    }
    const target = questions[nextIdx];
    state.block = target.block;
    state.qnum = target.qnum;
    state.scrollY = 0;
    saveState();
    renderQuestion(false);
  }

  // ---------- Drawer (Item Review & Block Switcher) ----------
  function openDrawer() {
    drawerBlock = state.block;
    quizModeToggle.checked = state.quizMode;
    renderDrawer();
    drawerBackdrop.classList.remove("hidden");
    drawer.classList.remove("hidden");
  }

  function closeDrawer() {
    drawerBackdrop.classList.add("hidden");
    drawer.classList.add("hidden");
  }

  function renderDrawer() {
    const totalDone = Object.values(state.reviewed).filter(Boolean).length;
    const totalStarred = Object.values(state.starred).filter(Boolean).length;
    const totalMissed = Object.values(state.missed).filter(Boolean).length;
    drawerProgress.textContent = `${totalDone}/${questions.length} done · ${totalStarred} \u2605 · ${totalMissed} missed`;
    if (starCountEl) starCountEl.textContent = String(totalStarred);
    if (missedCountEl) missedCountEl.textContent = String(totalMissed);

    if (drawerFilters) {
      drawerFilters.querySelectorAll(".filter-pill").forEach((pill) => {
        pill.classList.toggle("active", pill.dataset.filter === drawerFilter);
      });
    }

    const showFiltered = drawerFilter !== "all";
    blockTabs.classList.toggle("hidden", showFiltered);
    itemGrid.classList.toggle("is-filtered", showFiltered);

    if (!showFiltered) {
      blockTabs.innerHTML = "";
      for (let b = 1; b <= 6; b++) {
        const bQs = questions.filter((q) => q.block === b);
        const bDone = bQs.filter((q) => state.reviewed[q.id]).length;
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = `block-tab${b === drawerBlock ? " active" : ""}`;
        tab.innerHTML = `<span>Block ${b}</span><span class="bt-meta">${bDone}/20</span>`;
        tab.addEventListener("click", () => {
          drawerBlock = b;
          renderDrawer();
        });
        blockTabs.appendChild(tab);
      }
    }

    itemGrid.innerHTML = "";
    const list = showFiltered
      ? questions.filter((q) => (drawerFilter === "starred" ? state.starred[q.id] : state.missed[q.id]))
      : questions.filter((q) => q.block === drawerBlock);

    if (!list.length) {
      itemGrid.innerHTML = `<div class="grid-empty">${
        drawerFilter === "starred" ? "No starred questions yet." : "No missed questions marked yet."
      }</div>`;
      return;
    }

    for (const q of list) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "grid-item";
      const isCurrent = q.block === state.block && q.qnum === state.qnum;
      const ans = state.answers[q.id];
      const isMissed = Boolean(state.missed[q.id]) || (Boolean(ans) && ans !== q.correct);
      if (isMissed) {
        cell.classList.add("is-wrong-ans");
      } else if (state.reviewed[q.id] || ans === q.correct) {
        cell.classList.add("is-done");
      }
      if (isCurrent) cell.classList.add("is-current");

      const qhl = state.highlights[q.id];
      const hasHl = qhl && ((qhl.stem && qhl.stem.length) || (qhl.expl && qhl.expl.length));
      const isStarred = Boolean(state.starred[q.id]);
      const label = showFiltered ? `B${q.block}·${q.qnum}` : String(q.qnum);
      cell.innerHTML =
        `${isStarred ? '<span class="star-pip" aria-hidden="true">&#9733;</span>' : ""}` +
        `${label}` +
        `${hasHl ? '<span class="hl-pip" aria-hidden="true"></span>' : ""}`;
      cell.addEventListener("click", () => {
        navigateTo(q.block, q.qnum, false);
        closeDrawer();
      });
      itemGrid.appendChild(cell);
    }
  }

  // ---------- USMLE Lab Values Modal ----------
  async function ensureLabsLoaded() {
    if (labsData.length) return;
    try {
      const resp = await fetch("./data/labs.json");
      if (resp.ok) labsData = await resp.json();
    } catch (_) {}
  }

  async function openLabs() {
    closeDrawer();
    labBackdrop.classList.remove("hidden");
    labModal.classList.remove("hidden");
    await ensureLabsLoaded();
    renderLabTabs();
    renderLabs();
  }

  function closeLabs() {
    labBackdrop.classList.add("hidden");
    labModal.classList.add("hidden");
  }

  function renderLabTabs() {
    labTabs.innerHTML = "";
    for (const sec of labsData) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `lab-tab${sec.id === activeLabTab ? " active" : ""}`;
      btn.textContent = sec.tab;
      btn.addEventListener("click", () => {
        activeLabTab = sec.id;
        labSearch.value = "";
        renderLabTabs();
        renderLabs();
        labBody.scrollTop = 0;
      });
      labTabs.appendChild(btn);
    }
  }

  function renderLabEntryRow(item) {
    const refHtml = (item.ref || []).map((line) => `<span>${line}</span>`).join("");
    const siHtml = (item.si || []).map((line) => `<span>${line}</span>`).join("");
    const cls = `lab-entry${item.indent ? " no-sep" : ""}`;
    const nameCls = `lab-name${item.indent ? " indented" : ""}`;
    return `<div class="${cls}"><div class="${nameCls}">${item.name}</div><div class="lab-vals">${refHtml}</div><div class="lab-vals">${siHtml}</div></div>`;
  }

  function renderLabs() {
    if (!labsData.length) {
      labBody.innerHTML = `<div class="lab-empty">Loading lab values...</div>`;
      return;
    }

    const q = (labSearch.value || "").trim().toLowerCase();
    if (q) {
      // Search across ALL 4 USMLE sections so you never have to guess the tab
      labColTitle.textContent = "RESULTS";
      let html = "";
      let totalHits = 0;
      for (const sec of labsData) {
        let secHtml = "";
        for (const grp of sec.groups) {
          const matches = grp.items.filter((it) => {
            if (it.sub) return false;
            const hay = `${it.name} ${it.search || ""} ${grp.title} ${sec.tab}`.toLowerCase();
            return hay.includes(q);
          });
          if (matches.length) {
            totalHits += matches.length;
            secHtml += `<div class="lab-group-title">${sec.tab} &middot; ${grp.title}</div>`;
            secHtml += matches.map((it) => renderLabEntryRow({ ...it, indent: false })).join("");
          }
        }
        html += secHtml;
      }
      labBody.innerHTML = totalHits ? html : `<div class="lab-empty">No lab values matching "${escapeHtml(labSearch.value.trim())}"</div>`;
      return;
    }

    const sec = labsData.find((s) => s.id === activeLabTab) || labsData[0];
    if (!sec) return;
    labColTitle.textContent = sec.heading;
    let html = "";
    for (const grp of sec.groups) {
      html += `<div class="lab-group-title">${grp.title}</div>`;
      for (const it of grp.items) {
        if (it.sub) {
          html += `<div class="lab-sub">${it.sub}</div>`;
        } else {
          html += renderLabEntryRow(it);
        }
      }
    }
    labBody.innerHTML = html;
  }

  // ---------- Lightbox ----------
  function openLightbox(src, alt) {
    lightboxImg.src = src;
    lightboxImg.alt = alt || "Clinical image";
    lightbox.classList.remove("hidden");
  }

  function closeLightbox() {
    lightbox.classList.add("hidden");
    lightboxImg.removeAttribute("src");
  }

  // ---------- Backup Export / Import ----------
  function exportBackup() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `free120-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Backup exported");
  }

  function importBackupFile(file) {
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      showToast("Backup file too large");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid");
        }
        state = sanitizeState(parsed);
        saveState();
        renderQuestion(true);
        renderDrawer();
        showToast("Backup restored");
      } catch (_) {
        showToast("Invalid backup file");
      }
    };
    reader.readAsText(file);
  }

  // ---------- Event Wiring (defensive guards) ----------
  labBtn?.addEventListener("click", openLabs);
  labClose?.addEventListener("click", closeLabs);
  labBackdrop?.addEventListener("click", closeLabs);
  labSearch?.addEventListener("input", renderLabs);

  reviewBtn?.addEventListener("click", openDrawer);
  drawerClose?.addEventListener("click", closeDrawer);
  drawerBackdrop?.addEventListener("click", closeDrawer);
  drawerFilters?.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      drawerFilter = pill.dataset.filter || "all";
      renderDrawer();
    });
  });

  prevBtn?.addEventListener("click", () => stepQuestion(-1));
  nextBtn?.addEventListener("click", () => stepQuestion(1));

  starBtn?.addEventListener("click", () => {
    const q = getCurrentQuestion();
    if (!q) return;
    const prevY = contentEl.scrollTop;
    if (state.starred[q.id]) {
      delete state.starred[q.id];
    } else {
      state.starred[q.id] = true;
    }
    state.scrollY = Math.round(prevY);
    saveState();
    renderQuestion(true);
  });

  missedBtn?.addEventListener("click", () => {
    const q = getCurrentQuestion();
    if (!q) return;
    const prevY = contentEl.scrollTop;
    if (state.missed[q.id]) {
      delete state.missed[q.id];
    } else {
      state.missed[q.id] = true;
    }
    state.scrollY = Math.round(prevY);
    saveState();
    renderQuestion(true);
  });

  doneBtn?.addEventListener("click", () => {
    const q = getCurrentQuestion();
    if (!q) return;
    const prevY = contentEl.scrollTop;
    if (state.reviewed[q.id]) {
      delete state.reviewed[q.id];
    } else {
      state.reviewed[q.id] = true;
    }
    state.scrollY = Math.round(prevY);
    saveState();
    renderQuestion(true);
  });

  stemImg?.addEventListener("click", () => {
    if (stemImg.src) openLightbox(stemImg.src, stemImg.alt);
  });
  lightboxClose?.addEventListener("click", closeLightbox);
  lightbox?.addEventListener("click", (e) => {
    if (e.target === lightbox) closeLightbox();
  });

  // Highlight selection listeners (desktop + mobile touch)
  document.addEventListener("selectionchange", () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(checkSelection, 120);
  });
  document.addEventListener("pointerup", (e) => {
    if (e.target && e.target.closest && e.target.closest("#hlBar")) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(checkSelection, 80);
  });

  // Tap existing highlight to re-color or remove it
  contentEl.addEventListener("click", (e) => {
    const mark = e.target.closest("mark.hl");
    if (!mark) {
      if (activeMarkToRemove) hideHlBar();
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;

    const zone = mark.dataset.zone;
    const idx = Number(mark.dataset.hlIdx);
    const curColor = mark.dataset.hlColor || "y";
    document.querySelectorAll("mark.hl.hl-focus").forEach((m) => m.classList.remove("hl-focus"));
    document.querySelectorAll(`mark.hl[data-zone="${zone}"][data-hl-idx="${idx}"]`).forEach((m) =>
      m.classList.add("hl-focus")
    );
    pendingSelection = null;
    activeMarkToRemove = { zone, index: idx };
    hlSwatches.forEach((b) => b.classList.toggle("active", b.dataset.color === curColor));
    hlRemoveBtn.classList.remove("hidden");
    hlBar.classList.remove("hidden");
  });

  // Prevent pointerdown on hlBar from clearing text selection on mobile/desktop
  hlBar.addEventListener("pointerdown", (e) => e.preventDefault());
  hlSwatches.forEach((btn) => {
    btn.addEventListener("click", () => applyHighlightColor(btn.dataset.color));
  });
  hlRemoveBtn.addEventListener("click", removeActiveHighlight);
  hlCancelBtn.addEventListener("click", () => {
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    hideHlBar();
  });

  // Persist scroll position smoothly
  contentEl.addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      state.scrollY = Math.round(contentEl.scrollTop);
      saveState();
    }, 250);
  }, { passive: true });

  // Quiz mode toggle
  quizModeToggle.addEventListener("change", () => {
    state.quizMode = quizModeToggle.checked;
    state.scrollY = Math.round(contentEl.scrollTop);
    saveState();
    renderQuestion(true);
  });

  // Export / Import
  exportBtn.addEventListener("click", exportBackup);
  importBtn.addEventListener("click", () => importFile.click());
  importFile.addEventListener("change", () => {
    if (importFile.files && importFile.files[0]) {
      importBackupFile(importFile.files[0]);
      importFile.value = "";
    }
  });

  // Keyboard shortcuts (desktop convenience)
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "Escape") {
      closeLightbox();
      closeLabs();
      closeDrawer();
      hideHlBar();
    } else if (e.key === "ArrowLeft" && drawer.classList.contains("hidden") && labModal.classList.contains("hidden")) {
      stepQuestion(-1);
    } else if (e.key === "ArrowRight" && drawer.classList.contains("hidden") && labModal.classList.contains("hidden")) {
      stepQuestion(1);
    }
  });

  // Service worker registration & clean auto-refresh on update
  if ("serviceWorker" in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swRefreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || swRefreshing) return;
      swRefreshing = true;
      location.reload();
    });
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  // Boot
  async function init() {
    loadState();
    try {
      const resp = await fetch("./data/questions.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      questions = await resp.json();
      renderQuestion(true);
      window.__APP_READY = true;
      if (location.search.includes("r=")) {
        history.replaceState(null, "", location.pathname);
      }
    } catch (err) {
      stemZone.innerHTML = `<p class="load-error">Could not load questions data. Open via a web server (or deployed link) rather than directly as a file:// URL.</p>`;
    }
  }

  init();
})();
