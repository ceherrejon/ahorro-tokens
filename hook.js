#!/usr/bin/env node
// ahorro-tokens: single hook entry point (mode = argv[2]).
// Fail-open by design: any error means no output and exit 0, so Claude Code keeps working normally.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const HOME = path.join(os.homedir(), '.claude', 'ahorro-tokens');
const STATE_DIR = path.join(HOME, 'state');
const LOG_DIR = path.join(HOME, 'logs');
const DEFAULTS = {
  readDedupeMinBytes: 4096,     // re-reads of unchanged files smaller than this are cheap; let them through
  bigReadBytes: 100000,         // ~25k tokens: ask for Grep + offset/limit first
  imageMaxEdge: 1000,           // screenshots are downscaled so their long edge is at most this (0 = off)
  imageJpegQuality: 80,
  logCompressMinChars: 5000,    // build/test output above this is summarized
  contextAlerts: [150000, 400000],
  agentAlertFrom: 6,
  agentAlertEvery: 5,
  screenshotTipAt: 3,
};

const BUILD_RE = /(^|[\s;&|(])(\.\/)?(gradlew?(\.bat)?|mvn|dotnet|msbuild|cargo|go\s+(build|test|vet)|npm\s+(i|install|ci|run|test|exec)|pnpm|yarn|bun\s+(install|run|test)|npx\s+\S+|tsc|vite|webpack|jest|vitest|pytest|pip3?\s+install|flutter|adb\s+(logcat|install|shell)|unity(\.exe)?|docker(\s+compose)?\s+(build|up|compose)|deno\s+(test|task|check)|supabase|netlify|playwright|eslint|next\s+build)\b/i;
const ERR_RE = /(error|failed|failure|exception|fatal|panic|traceback|cannot find|not found|denied|warning CS\d+|BUILD FAILED|FAILURE:|✗|×|\bFAIL\b)/i;
const SHOT_TOOLS = /^mcp__(Claude_Browser|claude-in-chrome)__(computer|browser_batch)$/;

function loadJson(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } }
const C = Object.assign({}, DEFAULTS, loadJson(path.join(HOME, 'config.json'), {}));

function out(o) { process.stdout.write(JSON.stringify(o)); }
function stateFile(sid) { return path.join(STATE_DIR, String(sid || 'nosession').replace(/[^\w-]/g, '_') + '.json'); }
function loadState(sid) {
  return Object.assign({ reads: {}, denied: {}, agents: 0, shots: 0, shotTip: false, imgTip: false, ctxAlerts: [], imgFull: {} },
    loadJson(stateFile(sid), {}));
}
function saveState(sid, s) { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(stateFile(sid), JSON.stringify(s)); }
function deny(reason) { out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }); }
const approxTok = bytes => Math.round(bytes / 4).toLocaleString('es-MX');
// Git Bash style /c/Users/... -> C:/Users/... so fs calls work on Windows.
const winPath = p => String(p || '').replace(/^\/([a-zA-Z])\//, (_, d) => d.toUpperCase() + ':/');

// --- PreToolUse:Read — skip re-reads of unchanged files and whole reads of huge files (deny once, then allow).
function preRead(inp) {
  const ti = Object.assign({}, inp.tool_input);
  if (!ti.file_path) return;
  ti.file_path = winPath(ti.file_path);
  let st;
  try { st = fs.statSync(ti.file_path); } catch { return; }
  if (!st.isFile()) return;
  const media = /\.(png|jpe?g|gif|webp|bmp|pdf|ipynb)$/i.test(ti.file_path);
  const scope = inp.agent_id || 'main';
  const key = [scope, path.resolve(ti.file_path).toLowerCase(), ti.offset || '', ti.limit || '', ti.pages || ''].join('|');
  const sig = st.size + ':' + Math.round(st.mtimeMs);
  const s = loadState(inp.session_id);
  const name = path.basename(ti.file_path);

  if (s.denied[key] === sig) {           // Claude repeated the exact read: it really needs it
    delete s.denied[key];
    s.reads[key] = sig;
    if (media) s.imgFull[path.resolve(ti.file_path).toLowerCase()] = true;
    return saveState(inp.session_id, s);
  }
  if (!media && s.reads[key] === sig && st.size >= C.readDedupeMinBytes) {
    s.denied[key] = sig;
    saveState(inp.session_id, s);
    return deny(`[ahorro-tokens] Ya leíste ${name} en esta conversación y no ha cambiado desde entonces. Usa el contenido que ya tienes en contexto. Si no lo tienes (subagente nuevo o contexto compactado), repite exactamente la misma lectura y se permitirá.`);
  }
  if (!media && !s.reads[key] && !ti.limit && !ti.pages && st.size >= C.bigReadBytes) {
    s.denied[key] = sig;
    saveState(inp.session_id, s);
    return deny(`[ahorro-tokens] ${name} pesa ${Math.round(st.size / 1024)} KB (~${approxTok(st.size)} tokens). Localiza primero lo que necesitas con Grep y lee solo ese tramo con offset/limit. Si de verdad necesitas el archivo completo, repite exactamente esta lectura y se permitirá.`);
  }
  // A second read of the same image means Claude wants full resolution: remember it for post-read.
  if (media && s.reads[key]) s.imgFull[path.resolve(ti.file_path).toLowerCase()] = true;
  s.reads[key] = sig;
  saveState(inp.session_id, s);
}

// --- PostToolUse:Read — downscale big screenshots before Claude sees them.
function postRead(inp) {
  const r = inp.tool_response;
  if (!C.imageMaxEdge || !r || r.type !== 'image' || !r.file || !r.file.base64) return;
  const d = r.file.dimensions || {};
  const w = d.displayWidth || d.originalWidth, h = d.displayHeight || d.originalHeight;
  if (!w || !h || Math.max(w, h) <= C.imageMaxEdge) return;
  const fp = winPath((inp.tool_input || {}).file_path);
  const s = loadState(inp.session_id);
  const absKey = path.resolve(fp).toLowerCase();
  if (s.imgFull[absKey]) { delete s.imgFull[absKey]; return saveState(inp.session_id, s); }

  const k = C.imageMaxEdge / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * k)), nh = Math.max(1, Math.round(h * k));
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = process.pid + '-' + Date.now();
  const src = path.join(LOG_DIR, `img-${stamp}.bin`), dst = path.join(LOG_DIR, `img-${stamp}.jpg`);
  try {
    fs.writeFileSync(src, Buffer.from(r.file.base64, 'base64'));
    const res = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(HOME, 'resize.ps1'), src, dst, String(nw), String(nh), String(C.imageJpegQuality)], { timeout: 15000, windowsHide: true });
    if (res.status !== 0 || !fs.existsSync(dst)) return;
    const b64 = fs.readFileSync(dst).toString('base64');
    if (b64.length >= r.file.base64.length && Math.max(w, h) <= 2 * C.imageMaxEdge) return;
    const updated = JSON.parse(JSON.stringify(r));
    updated.file.base64 = b64;
    updated.file.type = 'image/jpeg';
    updated.file.dimensions = Object.assign({}, d, { displayWidth: nw, displayHeight: nh });
    const o = { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: updated } };
    if (!s.imgTip) {
      o.hookSpecificOutput.additionalContext = `[ahorro-tokens] Las imágenes grandes llegan reducidas (aquí ${w}×${h} → ${nw}×${nh}). Si necesitas ver detalle fino, lee la misma imagen otra vez y llegará completa.`;
      s.imgTip = true;
      saveState(inp.session_id, s);
    }
    out(o);
  } finally {
    for (const f of [src, dst]) try { fs.unlinkSync(f); } catch {}
  }
}

// --- PostToolUse:Bash|PowerShell — summarize long build/test/install logs; full log stays on disk.
function postShell(inp) {
  const r = inp.tool_response;
  if (!r || typeof r.stdout !== 'string') return;
  const cmd = String((inp.tool_input || {}).command || '');
  if (/AHORRO_RAW|ahorro-tokens/.test(cmd) || !BUILD_RE.test(cmd)) return;
  const all = r.stdout + (r.stderr ? '\n' + r.stderr : '');
  if (all.length < C.logCompressMinChars) return;
  const lines = all.split(/\r?\n/);
  if (lines.length < 80) return;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, `${String(inp.session_id || 'x').slice(0, 8)}-${Date.now()}.log`);
  fs.writeFileSync(logPath, all);
  const head = lines.slice(0, 15), tail = lines.slice(-40), mid = lines.slice(15, -40);
  const seen = new Set(), errs = [];
  for (const l of mid) {
    if (errs.length >= 50) break;
    const t = l.trim();
    if (t && ERR_RE.test(t) && !seen.has(t)) { seen.add(t); errs.push(t.length > 300 ? t.slice(0, 300) + '…' : t); }
  }
  const summary = [
    `[ahorro-tokens] Salida resumida: ${lines.length} líneas (~${approxTok(all.length)} tokens). Log completo: ${logPath.replace(/\\/g, '/')}`,
    `(Para la salida íntegra, lee ese archivo por tramos o vuelve a correr el comando con AHORRO_RAW=1 en el entorno.)`,
    '--- primeras 15 líneas ---', ...head,
    `--- líneas con errores/avisos del tramo omitido (${errs.length}) ---`, ...errs,
    '--- últimas 40 líneas ---', ...tail,
  ].join('\n');
  if (summary.length > all.length * 0.7) return;
  out({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: Object.assign({}, r, { stdout: summary, stderr: '' }) } });
}

// --- PostToolUse on browser tools — one-time tip after several full-size screenshots.
function postShot(inp) {
  if (!SHOT_TOOLS.test(inp.tool_name || '')) return;
  const ti = inp.tool_input || {};
  const acts = Array.isArray(ti.actions) ? ti.actions.map(a => a && a.input || {}) : [ti];
  const full = acts.filter(a => a.action === 'screenshot' && !(a.scale < 1)).length;
  if (!full) return;
  const s = loadState(inp.session_id);
  s.shots += full;
  if (s.shots >= C.screenshotTipAt && !s.shotTip) {
    s.shotTip = true;
    out({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '[ahorro-tokens] Llevas varias capturas a tamaño completo y cada una se queda en el contexto. Usa scale: 0.5 (¼ de tokens) o zoom a la región que importa; si basta el texto, usa get_page_text/read_page.' } });
  }
  saveState(inp.session_id, s);
}

// --- PreToolUse:Agent|Task — remind about subagent cost once a session launches many.
function preAgent(inp) {
  if (inp.agent_id) return;
  const s = loadState(inp.session_id);
  s.agents += 1;
  saveState(inp.session_id, s);
  const n = s.agents;
  if (n < C.agentAlertFrom || (n - C.agentAlertFrom) % C.agentAlertEvery !== 0) return;
  out({
    systemMessage: `ahorro-tokens: esta sesión ya lanzó ${n} subagentes. Históricamente los subagentes fueron ~40% de tu gasto.`,
    hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `[ahorro-tokens] Van ${n} subagentes en esta sesión. Antes de lanzar más, confirma que hacen falta: pocas lecturas se hacen mejor aquí; para búsquedas usa Explore con model "haiku"; da briefs acotados y una sola ronda de revisión salvo que el usuario pida más.` },
  });
}

// Last main-thread context size, read from the tail of the transcript (cheap even for huge files).
function lastContext(transcript) {
  const fd = fs.openSync(transcript, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 1 << 20);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
      try {
        const o = JSON.parse(l);
        if (o.isSidechain || !o.message || !o.message.usage) continue;
        const u = o.message.usage;
        return (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      } catch {}
    }
  } finally { fs.closeSync(fd); }
  return 0;
}

// --- UserPromptSubmit — tell the user when the conversation has grown big.
function prompt(inp) {
  if (!inp.transcript_path) return;
  const ctx = lastContext(inp.transcript_path);
  const s = loadState(inp.session_id);
  const hit = C.contextAlerts.filter(t => ctx >= t && !s.ctxAlerts.includes(t));
  if (!hit.length) return;
  s.ctxAlerts.push(...hit);
  saveState(inp.session_id, s);
  const k = Math.round(ctx / 1000);
  out({
    systemMessage: `ahorro-tokens: esta conversación ya carga ~${k}k tokens que se releen en cada paso. Si lo que sigue es otra tarea, conviene una sesión nueva (o /clear).`,
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `[ahorro-tokens] El contexto ya va en ~${k}k tokens. Si este pedido es una tarea nueva y no relacionada con lo anterior, sugiere en una línea abrir una sesión nueva.` },
  });
}

function interpreterOk(cmd) {
  const cache = loadJson(path.join(HOME, 'env-cache.json'), {});
  const hit = cache[cmd];
  if (hit && Date.now() - hit.t < 86400000) return hit.ok;
  const args = cmd === 'py' ? ['-3', '--version'] : ['--version'];
  const r = cp.spawnSync(cmd, args, { timeout: 4000, windowsHide: true, encoding: 'utf8' });
  const ok = r.status === 0 && /Python\s+3/.test((r.stdout || '') + (r.stderr || ''));
  cache[cmd] = { ok, t: Date.now() };
  try { fs.writeFileSync(path.join(HOME, 'env-cache.json'), JSON.stringify(cache)); } catch {}
  return ok;
}

// Project hooks whose interpreter is missing (shared with the CLI doctor).
function brokenHooks(projectDir) {
  const found = [];
  for (const f of ['settings.json', 'settings.local.json']) {
    const j = loadJson(path.join(projectDir, '.claude', f), null);
    if (!j || !j.hooks) continue;
    for (const [ev, groups] of Object.entries(j.hooks)) for (const g of groups || []) for (const h of g.hooks || []) {
      const m = String(h.command || '').trim().match(/^(python3?|py)(\s|$)/);
      if (m && !interpreterOk(m[1])) found.push({ file: f, event: ev, matcher: g.matcher || '*', command: h.command });
    }
  }
  return found;
}

function cleanup() {
  const cutoff = Date.now() - 7 * 86400000;
  for (const dir of [STATE_DIR, LOG_DIR]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) try { const p = path.join(dir, n); if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch {}
  }
}

// --- SessionStart — housekeeping, reset read registry after compaction, warn about dead project hooks.
function sessionStart(inp) {
  cleanup();
  if (inp.source === 'compact' || inp.source === 'clear') resetReads(inp);
  if (inp.source !== 'startup' || !inp.cwd) return;
  const broken = brokenHooks(inp.cwd);
  if (!broken.length) return;
  const warned = loadJson(path.join(HOME, 'warned.json'), {});
  const key = inp.cwd.toLowerCase();
  if (warned[key] && Date.now() - warned[key] < 86400000) return;
  warned[key] = Date.now();
  try { fs.writeFileSync(path.join(HOME, 'warned.json'), JSON.stringify(warned)); } catch {}
  out({ systemMessage: `⚠ ahorro-tokens: ${broken.length} hook(s) de este proyecto no se están ejecutando porque falta Python (p. ej. "${broken[0].command.slice(0, 70)}"). Detalle: node "${path.join(HOME, 'ahorro.js')}" doctor` });
}

function resetReads(inp) {
  const s = loadState(inp.session_id);
  s.reads = {}; s.denied = {}; s.imgFull = {};
  saveState(inp.session_id, s);
}

const MODES = { 'pre-read': preRead, 'post-read': postRead, 'post-shell': postShell, 'post-shot': postShot,
  'pre-agent': preAgent, prompt, 'session-start': sessionStart, 'pre-compact': resetReads };

module.exports = { brokenHooks, interpreterOk, DEFAULTS };

if (require.main === module) {
  try {
    if (process.env.AHORRO_TOKENS_OFF === '1' || fs.existsSync(path.join(HOME, 'OFF'))) process.exit(0);
    const fn = MODES[process.argv[2]];
    if (fn) fn(JSON.parse(fs.readFileSync(0, 'utf8') || '{}'));
  } catch {}
  process.exit(0);
}
