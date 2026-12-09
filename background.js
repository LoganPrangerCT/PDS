const BASE = "http://127.0.0.1:8765";
const HOST = "com.capstone.gmail_hub";
const WATCH = "capstone-scan-watch";
const ACTIVE = new Set(["starting", "starting_ollama", "connecting_gmail", "fetching", "classifying", "stopping"]);
const ACTIONS = new Set(["allow", "review", "warn"]);
const VERDICTS = new Set(["safe", "spam", "phishing"]);
let lastFetch = 0;

async function api(path, body, timeout = 10000) {
  const {apiToken = ""} = await chrome.storage.local.get(["apiToken"]);
  if (!apiToken) throw new Error("Connect the local launcher first.");
  const response = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: {"Content-Type": "application/json", "Authorization": `Bearer ${apiToken}`},
    ...(body ? {body: JSON.stringify({api_version: "1", ...body})} : {}),
    signal: AbortSignal.timeout(timeout), cache: "no-store", redirect: "error"
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Local service returned HTTP ${response.status}.`);
  if (data.api_version !== "1") throw new Error("Update the local service to API version 1.");
  return data;
}

async function connect() {
  try { await api("/v1/status", null, 2000); return; } catch {}
  const response = await new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST, {command: "ensure_service"}, result => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error("Local launcher unavailable. Install the local launcher first."));
      else resolve(result);
    });
  });
  if (!response?.ok || !response.apiToken) throw new Error(response?.error || "Could not start the local service.");
  await chrome.storage.local.set({apiToken: response.apiToken});
}

function verdictFor(p) {
  if (VERDICTS.has(p?.verdict)) return p.verdict;
  if (p?.action === "warn") return "phishing";
  if (p?.action === "review") return "spam";
  if (p?.action === "allow") return "safe";
  return "unavailable";
}

function snapshot(scan) {
  const results = (Array.isArray(scan.results) ? scan.results : []).map(result => {
    const p = result.prediction;
    const valid = p && ACTIONS.has(p.action) && Number.isFinite(p.risk_score) && p.risk_score >= 0 && p.risk_score <= 1 && Array.isArray(p.indicators);
    return {
      message_id: String(result.message_id || ""), thread_id: String(result.thread_id || ""),
      action: valid ? p.action : "unavailable",
      verdict: valid ? verdictFor(p) : "unavailable",
      reasons: valid ? p.indicators.map(item => typeof item === "string" ? item : item?.detail).filter(x => typeof x === "string" && x).slice(0, 8) : [],
      model: valid && typeof p.model === "string" ? p.model : "",
      error: valid ? "" : String(result.error || "This email could not be checked. Scan again.")
    };
  }).filter(result => result.message_id || result.thread_id);
  return {revision: `${scan.job_id}:${scan.phase}:${scan.processed || 0}`, job_id: scan.job_id, phase: scan.phase,
    account_email: String(scan.account_email || ""), results};
}

async function remember(scan) {
  lastFetch = Date.now();
  if (!scan?.job_id) return null;
  const snap = snapshot(scan);
  const {scanSnapshot} = await chrome.storage.session.get(["scanSnapshot"]);
  if (scanSnapshot?.revision !== snap.revision) {
    await chrome.storage.session.set({scanSnapshot: snap});
    await chrome.storage.local.set({hubRevision: snap.revision});
  }
  if (ACTIVE.has(scan.phase)) { if (!await chrome.alarms.get(WATCH)) await chrome.alarms.create(WATCH, {periodInMinutes: 0.5}); }
  else await chrome.alarms.clear(WATCH);
  return snap;
}

async function refreshStatus(timeout = 3000) {
  const data = await api("/v1/status", null, timeout);
  await remember(data.scan);
  return data.scan;
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== WATCH) return;
  refreshStatus().catch(() => chrome.alarms.clear(WATCH));
});

async function inboxResults() {
  const {enabled = true} = await chrome.storage.local.get(["enabled"]);
  if (!enabled) return {enabled: false, results: []};
  let {scanSnapshot: snap} = await chrome.storage.session.get(["scanSnapshot"]);
  if (snap && ACTIVE.has(snap.phase) && Date.now() - lastFetch > 4000) {
    try { await refreshStatus(); ({scanSnapshot: snap} = await chrome.storage.session.get(["scanSnapshot"])); } catch {}
  }
  return {enabled: true, phase: snap?.phase || "idle", account_email: snap?.account_email || "", results: snap?.results || []};
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const fromPopup = !sender.tab && sender.url === `chrome-extension://${chrome.runtime.id}/settings.html`;
  const fromGmail = sender.tab && sender.url?.startsWith("https://mail.google.com/");
  if (message?.type === "CAPSTONE_INBOX_RESULTS" && fromGmail) {
    inboxResults().catch(() => ({results: []})).then(sendResponse);
    return true;
  }
  if (!fromPopup || !["CAPSTONE_HUB_CONNECT", "CAPSTONE_HUB_SCAN", "CAPSTONE_HUB_STATUS", "CAPSTONE_HUB_STOP"].includes(message?.type)) return false;
  (async () => {
    if (message.type === "CAPSTONE_HUB_CONNECT" || message.type === "CAPSTONE_HUB_SCAN") await connect();
    let scan;
    if (message.type === "CAPSTONE_HUB_SCAN") {
      scan = (await api("/v1/scan", {engine: "classifier", limit: message.limit})).scan;
    } else if (message.type === "CAPSTONE_HUB_STOP") {
      scan = (await api("/v1/scan/stop", {})).scan;
    } else {
      scan = (await api("/v1/status", null, 3000)).scan;
    }
    await remember(scan);
    return {status: "ok", scan};
  })().catch(error => ({status: "unavailable", error: error.message || "The local hub is unavailable."})).then(sendResponse);
  return true;
});
