// Drives a private headless Chrome against the isolated web server and API.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WEB_PORT, API_PORT } from "./environment.mjs";
import { PASSWORD, TENANTS } from "./seed.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(run, label, timeout = 12000) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { last = await run(); if (last) return last; } catch (error) { last = error.message; } await sleep(60); }
  throw new Error(`Timed out: ${label} (${last})`);
}

export async function openBrowser(user) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "sales-report-chrome-"));
  const chrome = spawn(process.env.TEST_BROWSER === "edge" ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" : "C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });
  const port = (await until(async () => (await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0], "Chrome"));
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === "page"), "page");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0; const pending = new Map(); const errors = []; const requests = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((arg) => arg.value || arg.description || "").join(" ").slice(0, 400));
    if (message.method === "Page.javascriptDialogOpening") { errors.push(`dialog: ${message.params.message}`); call("Page.handleJavaScriptDialog", { accept: true }); }
    if (message.method === "Network.requestWillBeSent" && message.params.request.url.includes("/api/reports/")) requests.push({ url: message.params.request.url.split("/api")[1], method: message.params.request.method, body: message.params.request.postData });
    if (message.method === "Fetch.requestPaused") onPaused(message.params);
    const waiting = pending.get(message.id); if (!waiting) return; pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message)); else waiting.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { id += 1; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async (code) => { const result = await call("Runtime.evaluate", { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "page error"); return result.result.value; };
  const size = (width, height) => call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const shot = async (file) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64")); };
  const place = (find) => until(() => run(`const e=(${find}); if(!e||e.disabled) return null; e.scrollIntoView({block:"nearest"}); const r=e.getBoundingClientRect(); return r.width?{x:r.x+r.width/2,y:r.y+r.height/2}:null;`), `find ${find}`);
  const hover = async (find) => { const at = await place(find); await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }); await sleep(60); };
  const click = async (find) => { const at = await place(find); for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }); };
  const button = (text, within = "document") => click(`[...${within}.querySelectorAll('button')].find(b=>(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)})&&b.offsetParent)`);
  const type = async (find, text) => { await click(find); await sleep(80); await run(`(${find}).select?.()`); await call("Input.insertText", { text }); };
  const close = async () => { socket.close(); const gone = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill(); await gone; await sleep(300); await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); };
  // Network faults: rule(url) returns { delay, fail, status, body } or nothing.
  let rule = null; let caught = 0;
  const onPaused = async ({ requestId, request }) => {
    const act = request.method === "OPTIONS" ? null : rule?.(request.url); if (request.method !== "OPTIONS") caught += 1;
    if (act?.delay) await sleep(act.delay);
    const answer = act?.fail ? call("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" })
      : act?.status ? call("Fetch.fulfillRequest", { requestId, responseCode: act.status, responseHeaders: [["access-control-allow-origin", `http://127.0.0.1:${WEB_PORT}`], ["access-control-allow-credentials", "true"], ["content-type", "application/json"]].map(([name, value]) => ({ name, value })), body: Buffer.from(act.body || "").toString("base64") })
        : call("Fetch.continueRequest", { requestId });
    await answer.catch(() => {}); // The page may have cancelled it meanwhile.
  };
  const fault = async (next) => { rule = next; caught = 0; await call("Fetch.enable", { patterns: [{ urlPattern: "*/api/reports/sales/*" }] }); };
  const heal = async () => { const seen = caught; rule = null; await call("Fetch.disable"); return seen; };
  try {
    await Promise.all([call("Runtime.enable"), call("Page.enable"), call("Network.enable")]);
    await size(1366, 768);
    await call("Page.navigate", { url: `http://127.0.0.1:${WEB_PORT}/` });
    await until(() => run(`return location.port==="${WEB_PORT}" && document.readyState==="complete"`), "web server", 90000);
    const signedIn = await run(`const r=await fetch("http://127.0.0.1:${API_PORT}/api/login",{method:"POST",credentials:"include",headers:{"content-type":"application/json","x-erp-browser":"1"},body:JSON.stringify(${JSON.stringify({ userName: `user-${user}`, password: PASSWORD, firmId: (TENANTS[user] || TENANTS.main).firmId })})}); return r.status`);
    if (signedIn !== 200) throw new Error(`sign-in ${signedIn}`);
    errors.length = 0;
    await call("Page.navigate", { url: `http://127.0.0.1:${WEB_PORT}/` });
    await until(() => run(`return !!document.querySelector('input[aria-label="Search modules"]')`), "dashboard", 45000);
  } catch (error) { await shot(path.join(os.tmpdir(), "sales-report-failed.png")).catch(() => {}); await close(); throw error; }
  const openReport = async (title) => {
    // Through the menu, as a user would.
    await hover(`document.querySelector('.nav-item-reports .nav-header')`);
    await hover(`[...document.querySelectorAll('.report-category-row')].find(e=>e.textContent.trim()==="Sales Reports")`);
    await click(`[...document.querySelectorAll('.report-subreport-item')].find(e=>e.textContent.trim()===${JSON.stringify(title)})`);
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 5 });
  };
  return { call, run, size, shot, hover, click, button, type, close, openReport, fault, heal, errors, requests, until };
}
