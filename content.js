(() => {
  const ACTIVE = new Set(["starting", "starting_ollama", "connecting_gmail", "fetching", "classifying", "stopping"]);
  const RANK = {phishing: 3, spam: 2, unavailable: 1, safe: 0};
  const ACTION_TO_VERDICT = {warn: "phishing", review: "spam", allow: "safe", unavailable: "unavailable"};
  const LABELS = {
    phishing: ["Confident phishing", "Confident phishing"],
    spam: ["Possible phishing", "Possible phishing"],
    safe: ["Safe", "Safe: no warning signs found"],
    unavailable: ["Not checked", "Email check unavailable"]
  };
  const NOTE = "A scan result is a reason to check, not proof. No warning does not guarantee an email is safe.";
  const SVG = "http://www.w3.org/2000/svg";
  const SHAPES = {
    phishing: "M8.27 3h7.46L21 8.27v7.46L15.73 21H8.27L3 15.73V8.27Z",
    spam: "M12 2.7 22.1 20.3H1.9Z",
    safe: "M12 2.75a9.25 9.25 0 1 0 0 18.5 9.25 9.25 0 0 0 0-18.5Z",
    unavailable: "M12 2.75a9.25 9.25 0 1 0 0 18.5 9.25 9.25 0 0 0 0-18.5Z"
  };
  const GLYPHS = {
    phishing: [["path", {d: "M12 7.4v5.4", "stroke-width": 2.4}], ["circle", {cx: 12, cy: 16.5, r: 1.35, fill: "currentColor", stroke: "none"}]],
    spam: [["path", {d: "M12 9.3v4.7", "stroke-width": 2.3}], ["circle", {cx: 12, cy: 17.4, r: 1.25, fill: "currentColor", stroke: "none"}]],
    safe: [["path", {d: "m7.7 12.3 2.9 2.9 5.7-5.9", "stroke-width": 2.4}]],
    unavailable: [["path", {d: "M8 12h8", "stroke-width": 2.4}]]
  };
  let results = [], phase = "idle", account = "", observer = null, decorateTimer = 0, pollTimer = 0;
  let refreshing = false, again = false;

  function verdictOf(result) {
    if (result?.verdict && result.verdict in RANK) return result.verdict;
    return ACTION_TO_VERDICT[result?.action] || "unavailable";
  }

  function icon(verdict) {
    const key = verdict in SHAPES ? verdict : "unavailable";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("fds-icon");
    const shape = document.createElementNS(SVG, "path");
    shape.setAttribute("d", SHAPES[key]);
    shape.classList.add("fds-shape");
    svg.append(shape);
    for (const [tag, attrs] of GLYPHS[key]) {
      const node = document.createElementNS(SVG, tag);
      for (const [k, value] of Object.entries({fill: "none", stroke: "currentColor", "stroke-linecap": "round", "stroke-linejoin": "round", ...attrs})) node.setAttribute(k, value);
      node.classList.add("fds-glyph");
      svg.append(node);
    }
    return svg;
  }

  const detail = document.createElement("div");
  detail.className = "fds-detail";
  detail.setAttribute("role", "dialog");
  detail.setAttribute("aria-label", "Scan result details");
  detail.hidden = true;
  document.body.append(detail);
  function closeDetails() { detail.hidden = true; }
  document.addEventListener("click", event => {
    if (!detail.hidden && !detail.contains(event.target) && !event.target.closest?.(".fds-mark")) closeDetails();
  }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeDetails(); });
  window.addEventListener("scroll", closeDetails, true);

  function showDetails(node, result, keyboard) {
    const verdict = verdictOf(result);
    const head = document.createElement("div"); head.className = "fds-detail-head";
    const badge = document.createElement("span"); badge.className = "fds-detail-icon"; badge.append(icon(verdict));
    const title = document.createElement("strong"); title.textContent = LABELS[verdict][1];
    const close = document.createElement("button"); close.type = "button"; close.className = "fds-close";
    close.setAttribute("aria-label", "Close"); close.addEventListener("click", closeDetails);
    const x = document.createElementNS(SVG, "svg"); x.setAttribute("viewBox", "0 0 24 24"); x.setAttribute("aria-hidden", "true");
    const xPath = document.createElementNS(SVG, "path"); xPath.setAttribute("d", "M7 7l10 10M17 7 7 17"); x.append(xPath); close.append(x);
    const heading = document.createElement("div"); heading.className = "fds-detail-title";
    const kicker = document.createElement("span"); kicker.textContent = "Scan result";
    heading.append(kicker, title);
    head.append(badge, heading, close);
    const list = document.createElement("ul");
    const reasons = result.reasons.length ? result.reasons : [verdict === "unavailable" ? (result.error || "This email could not be checked. Scan again.")
      : verdict === "safe" ? "The scan found no warning signs."
      : verdict === "spam" ? "Possible phishing signals detected. Review the sender and links before acting."
      : "High-confidence phishing signals detected. Do not click links or share credentials."];
    for (const reason of reasons) { const li = document.createElement("li"); li.textContent = reason; list.append(li); }
    const note = document.createElement("small"); note.textContent = (result.model ? `Detector: ${result.model}. ` : "") + NOTE;
    detail.replaceChildren(head, list, note);
    detail.dataset.action = result.action || "unavailable";
    detail.dataset.verdict = verdict;
    detail.hidden = false;
    const r = node.getBoundingClientRect();
    detail.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - detail.offsetWidth - 8))}px`;
    detail.style.top = `${Math.max(8, Math.min(r.bottom + 8, window.innerHeight - detail.offsetHeight - 8))}px`;
    if (keyboard) close.focus({preventScroll: true});
  }

  function place(target, result, variant) {
    let node = [...target.children].find(child => child.classList.contains("fds-mark"));
    if (!result) { node?.remove(); return; }
    const verdict = verdictOf(result);
    const key = JSON.stringify([variant, verdict, result.action, result.reasons, result.error || ""]);
    if (node?.dataset.key === key) { node.fdsResult = result; return; }
    if (!node) {
      node = document.createElement("button");
      node.type = "button";
      node.className = "fds-mark";
      for (const type of ["mousedown", "mouseup", "click"]) node.addEventListener(type, event => {
        event.preventDefault(); event.stopPropagation();
        if (type === "click") showDetails(node, node.fdsResult, event.detail === 0);
      }, true);
      if (variant === "row") target.prepend(node); else target.append(node);
    }
    const [short, long] = LABELS[verdict];
    node.dataset.key = key;
    node.dataset.action = result.action || "unavailable";
    node.dataset.verdict = verdict;
    node.dataset.variant = variant;
    node.fdsResult = result;
    node.replaceChildren(icon(verdict));
    if (variant === "open") { const text = document.createElement("span"); text.textContent = short; node.append(text); }
    node.title = `${long}${result.reasons.length ? "\n" + result.reasons.join("\n") : ""}\n${NOTE}`;
    node.setAttribute("aria-label", `${long}. Show details.`);
  }

  function strongest(matches) {
    return matches.sort((a, b) => RANK[verdictOf(b)] - RANK[verdictOf(a)])[0];
  }

  function decorate() {
    clearTimeout(decorateTimer);
    const gmail = globalThis.CapstoneGmail;
    if (!gmail) return;
    const usable = results.length && account && gmail.accountEmails().includes(account);
    for (const {ids, target} of gmail.rows()) {
      place(target, usable ? strongest(results.filter(r => ids.has(r.thread_id) || ids.has(r.message_id))) : null, "row");
    }
    for (const {id, target} of gmail.openMessages()) {
      place(target, usable ? strongest(results.filter(r => r.message_id === id)) : null, "open");
    }
    if (!usable) document.querySelectorAll(".fds-mark").forEach(node => node.remove());
  }
  function scheduleDecorate() {
    clearTimeout(decorateTimer);
    if (!document.hidden) decorateTimer = setTimeout(decorate, 200);
  }

  function ours(node) { return node.nodeType === 1 && (node.classList.contains("fds-mark") || node.closest(".fds-mark, .fds-detail")); }
  function watch(on) {
    if (on && !observer) {
      observer = new MutationObserver(records => {
        if (records.some(r => ![...r.addedNodes, ...r.removedNodes].every(n => n.nodeType !== 1 || ours(n)))) scheduleDecorate();
      });
      observer.observe(document.documentElement, {childList: true, subtree: true});
      window.addEventListener("hashchange", scheduleDecorate);
    } else if (!on && observer) {
      observer.disconnect(); observer = null;
      window.removeEventListener("hashchange", scheduleDecorate);
    }
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (ACTIVE.has(phase) && !document.hidden) pollTimer = setTimeout(refresh, 5000);
  }

  function apply(response) {
    const enabled = response?.enabled !== false;
    results = enabled && Array.isArray(response?.results) ? response.results.filter(r => r && (r.verdict in RANK || r.action in ACTION_TO_VERDICT))
      .map(r => ({...r, verdict: verdictOf(r), reasons: Array.isArray(r.reasons) ? r.reasons.filter(x => typeof x === "string") : []})) : [];
    phase = enabled ? response?.phase || "idle" : "idle";
    account = enabled ? String(response?.account_email || "").toLowerCase() : "";
    if (!results.length) closeDetails();
    watch(results.length > 0);
    decorate();
    schedulePoll();
  }
  async function refresh() {
    if (refreshing) { again = true; return; }
    refreshing = true;
    try { apply(await chrome.runtime.sendMessage({type: "CAPSTONE_INBOX_RESULTS"})); }
    catch { apply(null); }
    finally { refreshing = false; if (again) { again = false; void refresh(); } }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === undefined || area === "local") && ("hubRevision" in changes || "enabled" in changes)) void refresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { clearTimeout(pollTimer); clearTimeout(decorateTimer); return; }
    if (ACTIVE.has(phase)) void refresh(); else if (results.length) scheduleDecorate();
  });
  void refresh();
})();
