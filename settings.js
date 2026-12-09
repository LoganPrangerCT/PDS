const $ = selector => document.querySelector(selector);
const active = new Set(["starting", "starting_ollama", "connecting_gmail", "fetching", "classifying", "stopping"]);
const phaseNames = {idle:"Ready", starting:"Starting", starting_ollama:"Starting", connecting_gmail:"Connecting", fetching:"Reading inbox", classifying:"Checking emails", stopping:"Stopping", complete:"Scan complete", cancelled:"Scan stopped", error:"Needs attention"};
let sending = false, polling = false, currentPhase = "idle", hasScanAttempt = false;
let resultsRevision = "";
let pollTimer, actionRevision = 0;
const SVG = "http://www.w3.org/2000/svg";
const SHAPES = {
  phishing: "M8.27 3h7.46L21 8.27v7.46L15.73 21H8.27L3 15.73V8.27Z",
  spam: "M12 2.7 22.1 20.3H1.9Z",
  safe: "M12 2.75a9.25 9.25 0 1 0 0 18.5 9.25 9.25 0 0 0 0-18.5Z",
  unavailable: "M12 2.75a9.25 9.25 0 1 0 0 18.5 9.25 9.25 0 0 0 0-18.5Z"
};
const GLYPHS = {
  phishing: [["path", {d: "M12 7.4v5.4", "stroke-width": 2.4}], ["circle", {cx: 12, cy: 16.5, r: 1.35}]],
  spam: [["path", {d: "M12 9.3v4.7", "stroke-width": 2.3}], ["circle", {cx: 12, cy: 17.4, r: 1.25}]],
  safe: [["path", {d: "m7.7 12.3 2.9 2.9 5.7-5.9", "stroke-width": 2.4}]],
  unavailable: [["path", {d: "M8 12h8", "stroke-width": 2.4}]]
};
function verdictOf(p) {
  if (!p) return "unavailable";
  if (p.verdict && p.verdict in SHAPES) return p.verdict;
  if (p.action === "warn") return "phishing";
  if (p.action === "review") return "spam";
  if (p.action === "allow") return "safe";
  return "unavailable";
}
function badgeIcon(verdict) {
  const key = verdict in SHAPES ? verdict : "unavailable";
  const svg = document.createElementNS(SVG, "svg"); svg.setAttribute("viewBox", "0 0 24 24");
  const shape = document.createElementNS(SVG, "path"); shape.setAttribute("d", SHAPES[key]); shape.setAttribute("class", "shape"); svg.append(shape);
  for (const [tag, attrs] of GLYPHS[key]) {
    const node = document.createElementNS(SVG, tag);
    for (const [k, value] of Object.entries(attrs)) node.setAttribute(k, value);
    node.setAttribute("class", tag === "circle" ? "glyph dot-glyph" : "glyph");
    svg.append(node);
  }
  return svg;
}

function message(text = "") {
  $("#status").textContent = text;
  $("#status").hidden = !text;
}
function render(scan) {
  currentPhase = scan.phase;
  const busy = active.has(scan.phase);
  clearTimeout(pollTimer);
  if (busy) pollTimer = setTimeout(poll, 1500);
  document.body.dataset.state = scan.phase === "error" ? "error" : busy ? "busy" : "ready";
  $("#phase").textContent = phaseNames[scan.phase] || "Ready";
  $("#scan").disabled = busy || sending;
  $("#scan span").textContent = busy ? "Scanning…" : "Scan inbox";
  $("#stop").hidden = !busy;
  $("#stop").disabled = !busy || scan.phase === "stopping";
  $("#limit").disabled = busy;
  $("#progress").hidden = !busy;
  $("#progress").max = Math.max(scan.total || 0, 1);
  $("#progress").value = scan.processed || 0;
  if (busy && !scan.total) $("#progress").removeAttribute("value");
  message(scan.phase === "error" ? scan.message || "Scan failed. Try again." : "");
  const results = scan.results || [];
  const warnings = results.filter(r => ["phishing", "spam"].includes(verdictOf(r.prediction)));
  const errors = scan.errors || results.filter(r => !r.prediction).length;
  $("#summary").hidden = !scan.total;
  $("#summary").textContent = `${scan.processed || 0}${busy ? " / " + scan.total : ""} checked · ${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"}${errors ? " · " + errors + " unavailable" : ""}`;
  $("#summary").title = scan.account_email || "";
  const revision = JSON.stringify([results, scan.account_email]);
  if (revision === resultsRevision) return;
  resultsRevision = revision;
  const list = $("#results"); list.replaceChildren();
  for (const result of results.filter(r => verdictOf(r.prediction) !== "safe")) {
    const p = result.prediction;
    const verdict = verdictOf(p);
    const li = document.createElement("li"); li.dataset.action = p?.action || "unavailable"; li.dataset.verdict = verdict;
    const details = document.createElement("details"), summary = document.createElement("summary");
    const icon = document.createElement("span"); icon.className = "result-icon"; icon.setAttribute("aria-hidden", "true"); icon.append(badgeIcon(verdict));
    const text = document.createElement("span"); text.className = "result-text";
    const title = document.createElement("strong"); title.textContent = result.subject || "(No subject)"; title.title = title.textContent;
    const action = document.createElement("small");
    action.textContent = verdict === "phishing" ? "Confident phishing" : verdict === "spam" ? "Possible phishing" : "Check unavailable";
    text.append(title, action); summary.append(icon, text); details.append(summary);
    const reasons = document.createElement("p"); reasons.className = "reason";
    reasons.textContent = p ? p.indicators.map(item => typeof item === "string" ? item : item.detail).filter(Boolean).join(" ") || "Review the message before following links." : result.error || "Try scanning again.";
    details.append(reasons);
    const id = result.thread_id || result.message_id;
    if (id && scan.account_email) {
      const link = document.createElement("a"); link.textContent = "Open in Gmail";
      link.href = `https://mail.google.com/mail/?authuser=${encodeURIComponent(scan.account_email)}#all/${encodeURIComponent(id)}`;
      link.target = "_blank"; link.rel = "noopener noreferrer"; details.append(link);
    }
    li.append(details); list.append(li);
  }
}
function showError(error, initial = false) {
  clearTimeout(pollTimer);
  currentPhase = "idle";
  document.body.dataset.state = initial ? "ready" : "error";
  $("#phase").textContent = initial ? "Ready" : "Couldn’t scan";
  $("#scan").disabled = false; $("#scan span").textContent = "Scan inbox";
  $("#stop").hidden = true; $("#stop").disabled = true;
  $("#limit").disabled = false; $("#progress").hidden = true;
  message(initial ? "" : error || "Check the local launcher and try again.");
}
async function send(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({type, ...extra});
  if (result?.status !== "ok") throw new Error(result?.error || "Local service unavailable.");
  return result;
}
async function poll(initial = false) {
  if (polling || sending) return;
  polling = true;
  const revision = actionRevision;
  try {
    const {scan} = await send("CAPSTONE_HUB_STATUS");
    if (revision === actionRevision) render(scan);
  } catch (error) {
    if (revision === actionRevision) showError(error.message, initial && !hasScanAttempt);
  }
  finally { polling = false; }
}
$("#scan").addEventListener("click", async () => {
  const limit = Number($("#limit").value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {message("Choose 1–50 emails."); return;}
  hasScanAttempt = true;
  actionRevision++;
  clearTimeout(pollTimer);
  sending = true; $("#scan").disabled = true; $("#phase").textContent = "Starting"; message();
  try {
    await chrome.storage.local.set({scanLimit:limit});
    render((await send("CAPSTONE_HUB_SCAN", {limit})).scan);
  } catch (error) {showError(error.message);}
  finally {sending = false; $("#scan").disabled = active.has(currentPhase);}
});
$("#stop").addEventListener("click", async () => {
  actionRevision++;
  clearTimeout(pollTimer);
  try {render((await send("CAPSTONE_HUB_STOP")).scan);} catch (error) {showError(error.message);}
});
$("#enabled").addEventListener("change", async () => {
  try {await chrome.storage.local.set({enabled:$("#enabled").checked});}
  catch {$("#enabled").checked = !$("#enabled").checked; message("Couldn’t save. Try again.");}
});
(async () => {
  const values = await chrome.storage.local.get(["enabled", "scanLimit"]);
  $("#enabled").checked = values.enabled !== false;
  $("#limit").value = values.scanLimit || 25;
  await poll(true);
})();
