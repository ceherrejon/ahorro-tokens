#!/usr/bin/env node
// ahorro-tokens CLI: instalar | desinstalar | estado | pausar | reanudar | doctor | proyectos [--aplicar] | reporte [--dias N] [--desde AAAA-MM-DD] [--guardar-base]
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { brokenHooks, interpreterOk, DEFAULTS } = require('./hook.js');

const CLAUDE = path.join(os.homedir(), '.claude');
const HOME = path.join(CLAUDE, 'ahorro-tokens');
const SETTINGS = path.join(CLAUDE, 'settings.json');
const CLAUDE_MD = path.join(CLAUDE, 'CLAUDE.md');
const SKILL_DIR = path.join(CLAUDE, 'skills', 'ahorro');
const INSTALL_STATE = path.join(HOME, 'install-state.json');
const HOOK = path.join(HOME, 'hook.js').replace(/\\/g, '/');
const MD_START = '<!-- ahorro-tokens:inicio -->', MD_END = '<!-- ahorro-tokens:fin -->';

// Native Claude Code settings that attack the biggest costs found in the history analysis.
const NATIVE = {
  autoCompactWindow: 250000,        // compacts before the conversation reaches ~250k (78% of spend happened above 200k)
  bashOutputMaxChars: 15000,        // longer shell output goes to a file with a preview
  skillListingMaxDescChars: 700,    // long skill descriptions are trimmed in the per-turn listing
};

// Specialized skill families: listed by name only (no description) unless a project turns them on.
const FAMILIES = {
  unity: ['2d-pixel-perfect', 'audio-setup-mixers', 'build-live-game', 'generate-editor-search-query', 'implement-in-app-purchases',
    'initialize-ai-navigation', 'levelplay-unity-integration', 'localization', 'manage-sprite-atlas', 'migrate-birp-to-urp',
    'new-unity-project', 'optimize-audio', 'optimize-text-mesh-pro', 'optimize-web', 'physics-3d-collision', 'setup-multiplayer-services',
    'setup-vivox-voice-chat', 'shader-graph-create-custom-node', 'sprite-editor', 'sprite-segment-3x3grid', 'tilemap-palette-create',
    'tilemap-ruletile-createempty', 'tilemap-ruletile-createfromsegment', 'ui', 'ui-imgui', 'ui-ugui', 'ui-uitk', 'unity-cli',
    'unity-package-management', 'urp-postprocessing', 'validate-urp-render-graph-renderer-feature'].map(s => 'unity:' + s),
  gsap: ['gsap-core', 'gsap-frameworks', 'gsap-performance', 'gsap-plugins', 'gsap-react', 'gsap-scrolltrigger', 'gsap-timeline', 'gsap-utils'],
  hyperframes: ['hyperframes', 'hyperframes-animation', 'hyperframes-audio', 'hyperframes-cli', 'hyperframes-core', 'hyperframes-creative',
    'hyperframes-keyframes', 'hyperframes-registry', 'hyperframes-studio', 'media-use'],
  vectorlab: ['ux-audit', 'spacing', 'typography', 'colour-palette', 'anti-slop', 'viewports', 'page-patterns', 'surfaces', 'forms', 'keyboard',
    'icon-buttons', 'defaults', 'verbs', 'errors', 'labels', 'loaders', 'empty-states', 'motion', 'transitions', 'reduced-motion'].map(s => 'vectorlab-ux-skills:' + s),
  canva: ['brand-check', 'bulk-create', 'cli', 'edit-design', 'get-design-feedback', 'implement-feedback', 'resize-for-social-media']
    .flatMap(s => ['canva:' + s, 'canva:canva-' + s]),
  cowork: ['cowork-plugin-management:cowork-plugin-customizer', 'cowork-plugin-management:create-cowork-plugin'],
};

const HOOKS = {
  PreToolUse: [['Read', 'pre-read', 5], ['Agent|Task', 'pre-agent', 5]],
  PostToolUse: [['Bash|PowerShell', 'post-shell', 10], ['Read', 'post-read', 20],
    ['mcp__Claude_Browser__computer|mcp__Claude_Browser__browser_batch|mcp__claude-in-chrome__computer|mcp__claude-in-chrome__browser_batch', 'post-shot', 5]],
  UserPromptSubmit: [[null, 'prompt', 5]],
  SessionStart: [[null, 'session-start', 15]],
  PreCompact: [[null, 'pre-compact', 5]],
};

const CLAUDE_MD_BLOCK = `${MD_START}
# Ahorro de tokens (todos los proyectos)
- Una tarea por sesión. Al terminar una tarea o cambiar de tema, sugiere al usuario abrir sesión nueva o /clear.
- Subagentes solo para trabajo realmente amplio o paralelo, con brief acotado; búsquedas con \`Explore\` y model "haiku"; una ronda de revisión salvo que el usuario pida más; no más de 3 en paralelo sin preguntar.
- No releas archivos que ya tienes en contexto sin cambios. Archivos grandes: primero Grep, luego Read con offset/limit.
- Logs de compilación o pruebas: filtra (\`| tail -n 60\`, \`| grep -iE "error|fail"\`) en vez de volcarlos completos.
- Capturas: por defecto \`scale: 0.5\` o \`zoom\` a la región; tamaño completo solo si hace falta ver detalle fino. Si basta el texto, \`get_page_text\`/\`read_page\`. Una captura por verificación, no por paso.
- Imágenes y láminas generadas: revísalas juntas en una hoja de miniaturas (un solo PNG) en vez de abrirlas una por una; no vuelvas a abrir una imagen ya revisada si no cambió.
- Tareas mecánicas o de rutina en subagentes con "sonnet" o "haiku"; Opus solo para diseño y depuración difícil (pásalo explícito con model "opus").
- Si la sesión corre en Opus y la tarea es de rutina (ediciones mecánicas, formato, preguntas rápidas), sugiere al usuario cambiar a Sonnet en el selector de modelo.
- Esfuerzo por defecto: medio. Si la tarea es realmente compleja (arquitectura, depuración difícil, diseño con muchas piezas, decisiones de alto impacto), dilo al inicio en una línea y sugiere al usuario subir el esfuerzo de la sesión (selector de esfuerzo o \`/effort high\`) o escribir "ultrathink" en su mensaje para ese turno; al terminar, sugiere volver a medio. Las subtareas complejas que delegues van en un subagente con effort "high"; las de rutina, sin effort.
${MD_END}`;

const SKILL_MD = `---
name: ahorro
description: Medir y reducir el gasto de tokens de Claude Code (reporte vs. línea base, diagnóstico de hooks rotos, skills especializadas por proyecto).
---

# ahorro-tokens

Herramienta instalada en \`~/.claude/ahorro-tokens/\`. Ejecuta con Bash el subcomando que pida el usuario y explica el resultado en pocas líneas, sin jerga:

- \`node ~/.claude/ahorro-tokens/ahorro.js reporte --dias 7\`: gasto de los últimos días comparado con la línea base (tarda 1–3 min; ejecútalo en segundo plano).
- \`node ~/.claude/ahorro-tokens/ahorro.js doctor\`: hooks de proyectos que no corren, configuración aplicada.
- \`node ~/.claude/ahorro-tokens/ahorro.js proyectos\`: qué familias de skills (Unity, GSAP, HyperFrames) se activan en cada proyecto; \`--aplicar\` para escribirlas.
- \`node ~/.claude/ahorro-tokens/ahorro.js estado | pausar | reanudar | desinstalar\`.

Los umbrales se ajustan en \`~/.claude/ahorro-tokens/config.json\`.
`;

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, o) => fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n');
const isOurs = h => Array.isArray(h.args) && h.args.some(a => String(a).replace(/\\/g, '/').includes('ahorro-tokens/hook.js'));

function stripOurHooks(hooks) {
  for (const ev of Object.keys(hooks || {})) {
    hooks[ev] = hooks[ev].map(g => Object.assign({}, g, { hooks: (g.hooks || []).filter(h => !isOurs(h)) })).filter(g => g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
  return hooks;
}

function instalar() {
  fs.mkdirSync(path.join(HOME, 'backups'), { recursive: true });
  if (!fs.existsSync(path.join(HOME, 'config.json'))) writeJson(path.join(HOME, 'config.json'), DEFAULTS);
  const raw = fs.readFileSync(SETTINGS, 'utf8');
  const s = JSON.parse(raw);
  fs.writeFileSync(path.join(HOME, 'backups', `settings-${Date.now()}.json`), raw);

  const prev = readJson(INSTALL_STATE, null) || { native: {}, skillKeys: [] };
  for (const [k, v] of Object.entries(NATIVE)) {
    if (!(k in prev.native)) prev.native[k] = k in s ? s[k] : null;
    s[k] = v;
  }
  s.skillOverrides = s.skillOverrides || {};
  for (const name of Object.values(FAMILIES).flat()) {
    if (!(name in s.skillOverrides)) { s.skillOverrides[name] = 'name-only'; if (!prev.skillKeys.includes(name)) prev.skillKeys.push(name); }
  }
  s.hooks = stripOurHooks(s.hooks || {});
  for (const [ev, list] of Object.entries(HOOKS)) {
    s.hooks[ev] = s.hooks[ev] || [];
    for (const [matcher, mode, timeout] of list) {
      const g = { hooks: [{ type: 'command', command: process.execPath, args: [HOOK, mode], timeout }] };
      if (matcher) g.matcher = matcher;
      s.hooks[ev].push(g);
    }
  }
  writeJson(SETTINGS, s);
  writeJson(INSTALL_STATE, prev);

  const md = fs.existsSync(CLAUDE_MD) ? fs.readFileSync(CLAUDE_MD, 'utf8') : '';
  const cleaned = removeMdBlock(md);
  fs.writeFileSync(CLAUDE_MD, cleaned.replace(/\s*$/, '') + '\n\n' + CLAUDE_MD_BLOCK + '\n');

  fs.mkdirSync(SKILL_DIR, { recursive: true });
  fs.writeFileSync(path.join(SKILL_DIR, 'SKILL.md'), SKILL_MD);

  console.log('ahorro-tokens instalado.');
  console.log(`- settings.json: ${Object.entries(NATIVE).map(([k, v]) => `${k}=${v}`).join(', ')}; ${prev.skillKeys.length} skills especializadas en "name-only"; ${Object.values(HOOKS).flat().length} hooks.`);
  console.log('- CLAUDE.md: bloque de reglas de ahorro agregado.');
  console.log('- Skill /ahorro creada.');
  console.log('- Respaldo de settings.json en', path.join(HOME, 'backups'));
  console.log('Aplica a las sesiones nuevas. Siguiente paso sugerido: node ahorro.js proyectos --aplicar');
}

function removeMdBlock(md) {
  const a = md.indexOf(MD_START), b = md.indexOf(MD_END);
  return a >= 0 && b > a ? md.slice(0, a).replace(/\s*$/, '\n') + md.slice(b + MD_END.length).replace(/^\s*/, '') : md;
}

function desinstalar() {
  const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  fs.writeFileSync(path.join(HOME, 'backups', `settings-${Date.now()}-pre-uninstall.json`), JSON.stringify(s, null, 2));
  const prev = readJson(INSTALL_STATE, { native: {}, skillKeys: [] });
  for (const [k, v] of Object.entries(prev.native)) { if (v === null) delete s[k]; else s[k] = v; }
  for (const k of prev.skillKeys) if (s.skillOverrides && s.skillOverrides[k] === 'name-only') delete s.skillOverrides[k];
  if (s.skillOverrides && !Object.keys(s.skillOverrides).length) delete s.skillOverrides;
  s.hooks = stripOurHooks(s.hooks || {});
  if (!Object.keys(s.hooks).length) delete s.hooks;
  writeJson(SETTINGS, s);
  if (fs.existsSync(CLAUDE_MD)) fs.writeFileSync(CLAUDE_MD, removeMdBlock(fs.readFileSync(CLAUDE_MD, 'utf8')));
  fs.rmSync(SKILL_DIR, { recursive: true, force: true });
  fs.rmSync(INSTALL_STATE, { force: true });
  console.log('ahorro-tokens desinstalado: settings restaurados, bloque de CLAUDE.md y skill /ahorro eliminados. Los archivos de la herramienta siguen en', HOME);
}

function estado() {
  const s = readJson(SETTINGS, {});
  const ours = Object.entries(s.hooks || {}).flatMap(([ev, gs]) => gs.flatMap(g => (g.hooks || []).filter(isOurs).map(h => `${ev}:${h.args[1]}`)));
  console.log('Hooks activos :', ours.length ? ours.join(', ') : 'ninguno');
  console.log('Pausado       :', fs.existsSync(path.join(HOME, 'OFF')) ? 'sí (archivo OFF presente)' : 'no');
  for (const k of Object.keys(NATIVE)) console.log(`${k.padEnd(14)}:`, s[k] ?? '(sin definir)');
  console.log('Skills ocultas:', Object.values(s.skillOverrides || {}).filter(v => v === 'name-only').length, '(name-only)');
  console.log('CLAUDE.md     :', fs.existsSync(CLAUDE_MD) && fs.readFileSync(CLAUDE_MD, 'utf8').includes(MD_START) ? 'bloque presente' : 'sin bloque');
}

// Known project folders from ~/.claude.json (worktrees and temp/scratch folders left out).
function knownProjects() {
  const j = readJson(path.join(os.homedir(), '.claude.json'), {});
  const seen = new Map();
  for (const p of Object.keys(j.projects || {})) {
    if (/[\\/]\.claude[\\/]worktrees[\\/]|AppData[\\/](Local|Roaming)[\\/](Temp|Claude)/i.test(p)) continue;
    const norm = path.resolve(p);
    if (fs.existsSync(norm) && !seen.has(norm.toLowerCase())) seen.set(norm.toLowerCase(), norm);
  }
  return [...seen.values()];
}

function detectFamilies(dir) {
  const fam = [];
  const has = rel => fs.existsSync(path.join(dir, rel));
  let subdirs = [];
  try { subdirs = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch {}
  if (has('ProjectSettings/ProjectVersion.txt') || subdirs.some(d => fs.existsSync(path.join(dir, d, 'ProjectSettings', 'ProjectVersion.txt')))) fam.push('unity');
  const pkgs = [path.join(dir, 'package.json'), ...subdirs.map(d => path.join(dir, d, 'package.json'))].filter(f => fs.existsSync(f));
  const deps = pkgs.map(f => { const p = readJson(f, {}); return Object.keys(Object.assign({}, p.dependencies, p.devDependencies)); }).flat();
  if (deps.includes('gsap')) fam.push('gsap');
  if (deps.some(d => /hyperframes/i.test(d)) || has('hyperframes.json')) fam.push('hyperframes');
  return fam;
}

function proyectos(aplicar) {
  for (const dir of knownProjects()) {
    const fam = detectFamilies(dir);
    if (!fam.length) { console.log(`- ${dir}: sin skills especializadas`); continue; }
    if (!aplicar) { console.log(`- ${dir}: activaría ${fam.join(', ')}`); continue; }
    const f = path.join(dir, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const j = readJson(f, {});
    j.skillOverrides = j.skillOverrides || {};
    for (const name of fam.flatMap(k => FAMILIES[k])) j.skillOverrides[name] = 'on';
    writeJson(f, j);
    ensureIgnored(dir);
    console.log(`- ${dir}: activadas ${fam.join(', ')} en .claude/settings.local.json`);
  }
}

// Keep settings.local.json out of git without touching the shared .gitignore.
function ensureIgnored(dir) {
  const git = path.join(dir, '.git');
  if (!fs.existsSync(git) || !fs.statSync(git).isDirectory()) return;
  const ex = path.join(git, 'info', 'exclude');
  const cur = fs.existsSync(ex) ? fs.readFileSync(ex, 'utf8') : '';
  const gi = fs.existsSync(path.join(dir, '.gitignore')) ? fs.readFileSync(path.join(dir, '.gitignore'), 'utf8') : '';
  if (/settings\.local\.json/.test(cur + gi)) return;
  fs.mkdirSync(path.dirname(ex), { recursive: true });
  fs.appendFileSync(ex, '\n.claude/settings.local.json\n');
}

function doctor() {
  console.log('Python disponible:', ['python', 'python3', 'py'].map(c => `${c}=${interpreterOk(c) ? 'sí' : 'no'}`).join(' '));
  let total = 0;
  for (const dir of knownProjects()) {
    const b = brokenHooks(dir);
    if (!b.length) continue;
    total += b.length;
    console.log(`\n✗ ${dir} — ${b.length} hook(s) sin ejecutarse:`);
    for (const h of b) console.log(`   ${h.file} ${h.event}[${h.matcher}]: ${h.command.slice(0, 110)}`);
  }
  console.log(total ? `\n${total} hooks de proyecto no corren. Arreglo: instalar Python 3 o reescribir esos hooks en Node.` : '\nTodos los hooks de proyecto pueden ejecutarse.');
  console.log('\nConfiguración global:'); estado();
}

// ---- Report: effective tokens (cache read 0.1x, cache write 2x, output 5x) from local transcripts.
async function reporte(args) {
  const dias = Number(argVal(args, '--dias') || 7);
  const desde = argVal(args, '--desde') ? new Date(argVal(args, '--desde') + 'T00:00:00') : new Date(Date.now() - dias * 86400000);
  const root = path.join(CLAUDE, 'projects');
  const files = [];
  const walk = (d, depth) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, depth + 1);
    else if (e.name.endsWith('.jsonl') && fs.statSync(p).mtimeMs >= desde.getTime()) files.push({ p, sub: depth > 1 });
  } };
  walk(root, 0);
  const K = { eff: 0, effBig: 0, effSub: 0, effOpus: 0, calls: 0, images: 0, sessions: 0, subagents: 0, firstCtx: [], denials: 0, summaries: 0, byProject: {}, minTs: null, maxTs: null };
  for (const f of files) {
    const proj = projectName(path.basename(path.dirname(f.sub ? path.dirname(path.dirname(f.p)) : f.p)) || '');
    const seen = new Set();
    let first = 0, calls = 0;
    const rl = readline.createInterface({ input: fs.createReadStream(f.p), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line || line.length < 20) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (!o.timestamp || new Date(o.timestamp) < desde) continue;
      if (!K.minTs || o.timestamp < K.minTs) K.minTs = o.timestamp;
      if (!K.maxTs || o.timestamp > K.maxTs) K.maxTs = o.timestamp;
      const m = o.message;
      if (!m) continue;
      if (o.type === 'assistant' && m.usage) {
        const key = (m.id || '') + '|' + (o.requestId || '');
        if (seen.has(key)) continue;
        seen.add(key);
        const u = m.usage, i = u.input_tokens || 0, cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0;
        const e = i + 2 * cw + 0.1 * cr + 5 * (u.output_tokens || 0);
        const ctx = i + cw + cr;
        if (calls === 0) first = ctx;
        calls++; K.calls++; K.eff += e;
        K.byProject[proj] = (K.byProject[proj] || 0) + e;
        if (ctx > 200000) K.effBig += e;
        if (f.sub) K.effSub += e;
        if (/opus/.test(m.model || '')) K.effOpus += e;
      } else if (Array.isArray(m.content)) {
        for (const c of m.content) if (c.type === 'tool_result') {
          const parts = Array.isArray(c.content) ? c.content : [{ type: 'text', text: String(c.content || '') }];
          for (const x of parts) {
            if (x.type === 'image') K.images++;
            else if (x.type === 'text' && x.text && x.text.includes('[ahorro-tokens]')) {
              if (x.text.includes('Salida resumida')) K.summaries++; else K.denials++;
            }
          }
        }
      }
    }
    if (!calls) continue;
    if (f.sub) K.subagents++; else { K.sessions++; K.firstCtx.push(first); }
  }
  const spanDays = K.minTs ? Math.max(1, (new Date(K.maxTs) - new Date(K.minTs)) / 86400000) : 1;
  const med = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
  const kpi = {
    desde: K.minTs, hasta: K.maxTs, dias: +spanDays.toFixed(1), sesiones: K.sessions, subagentes: K.subagents, llamadas: K.calls,
    efectivosPorDia: Math.round(K.eff / spanDays), pctContextoMayor200k: pct(K.effBig, K.eff), pctSubagentes: pct(K.effSub, K.eff),
    pctOpus: pct(K.effOpus, K.eff), imagenesPorDia: +(K.images / spanDays).toFixed(1), contextoInicialMediano: med(K.firstCtx),
    lecturasEvitadas: K.denials, logsResumidos: K.summaries,
    proyectos: Object.fromEntries(Object.entries(K.byProject).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, pct(v, K.eff)])),
  };
  if (args.includes('--guardar-base')) { writeJson(path.join(HOME, 'baseline.json'), kpi); console.log('Línea base guardada.'); }
  printReport(kpi, readJson(path.join(HOME, 'baseline.json'), null));
}

const pct = (a, b) => b ? +(100 * a / b).toFixed(1) : 0;
const argVal = (args, k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
function projectName(dir) {
  if (/scratch-workspaces/.test(dir)) return 'Sin carpeta';
  if (/Proyecto-Genetics/.test(dir)) return 'Proyecto Genetics';
  return dir.replace(/--claude-worktrees-.*$/, '').replace(/^C--Users-[^-]+-Desktop-/, '').replace(/^D--Proyectos-/, '').replace(/^D--/, '').replace(/-/g, ' ');
}

function printReport(k, base) {
  const M = n => (n / 1e6).toFixed(1) + 'M';
  const row = (label, now, then, fmt = x => x, lowerIsBetter = true) => {
    let delta = '';
    if (base && then != null && then !== 0) {
      const d = 100 * (now - then) / then;
      delta = `  (${d > 0 ? '+' : ''}${d.toFixed(0)}% vs. base ${fmt(then)}${(lowerIsBetter ? d < 0 : d > 0) ? ' ✓' : ''})`;
    }
    console.log(`${label.padEnd(34)} ${String(fmt(now)).padStart(9)}${delta}`);
  };
  console.log(`Periodo: ${String(k.desde).slice(0, 10)} → ${String(k.hasta).slice(0, 10)} (${k.dias} días) · ${k.sesiones} sesiones · ${k.subagentes} subagentes · ${k.llamadas} llamadas\n`);
  row('Tokens efectivos por día', k.efectivosPorDia, base && base.efectivosPorDia, M);
  row('% del gasto con contexto >200k', k.pctContextoMayor200k, base && base.pctContextoMayor200k, x => x + '%');
  row('% del gasto en subagentes', k.pctSubagentes, base && base.pctSubagentes, x => x + '%');
  row('% del gasto en Opus', k.pctOpus, base && base.pctOpus, x => x + '%');
  row('Imágenes por día', k.imagenesPorDia, base && base.imagenesPorDia);
  row('Contexto inicial mediano (tokens)', k.contextoInicialMediano, base && base.contextoInicialMediano);
  console.log(`${'Relecturas/lecturas grandes evitadas'.padEnd(34)} ${String(k.lecturasEvitadas).padStart(9)}`);
  console.log(`${'Logs de compilación resumidos'.padEnd(34)} ${String(k.logsResumidos).padStart(9)}`);
  console.log('\nGasto por proyecto:');
  for (const [p, v] of Object.entries(k.proyectos).slice(0, 8)) console.log(`  ${p.padEnd(30)} ${String(v).padStart(5)}%`);
}

const [cmd, ...rest] = process.argv.slice(2);
const run = {
  instalar, desinstalar, estado, doctor,
  pausar: () => { fs.writeFileSync(path.join(HOME, 'OFF'), ''); console.log('Hooks de ahorro-tokens en pausa (las opciones nativas y CLAUDE.md siguen activas).'); },
  reanudar: () => { fs.rmSync(path.join(HOME, 'OFF'), { force: true }); console.log('Hooks de ahorro-tokens reanudados.'); },
  proyectos: () => proyectos(rest.includes('--aplicar')),
  reporte: () => reporte(rest),
}[cmd];
if (!run) { console.log('Uso: node ahorro.js instalar | desinstalar | estado | pausar | reanudar | doctor | proyectos [--aplicar] | reporte [--dias N] [--desde AAAA-MM-DD] [--guardar-base]'); process.exit(1); }
Promise.resolve(run()).catch(e => { console.error('Error:', e.message); process.exit(1); });
