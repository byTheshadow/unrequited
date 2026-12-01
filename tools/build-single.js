#!/usr/bin/env node
/* Unrequited · 恋恋不忘 —— 单文件变体打包器（无依赖，只用 Node 内置模块）
 *
 * 用法：
 *   node tools/build-single.js            生成 dist/unrequited-single.html
 *
 * 为什么要自己写：仓库没有 package.json、也不许有（check-precache.js 会判失败），
 * 所以不能引 esbuild。好在这套代码的 ESM 语法面很窄，实测只有五种形态：
 *   import {a, b as c} from '...'   import * as ns from '...'   import def from '...'
 *   export function/const/class     export { a as b }（只有 dexie 一处，含 as default）
 * 没有 export default、没有 export *、没有副作用 import、没有 import.meta、没有顶层 await。
 *
 * 做法：把每个模块包成一个函数，import/export 在源码层面改写成 __req()/__exports，
 * 其余代码一个字符都不动。所以：
 *   - 不做 minify（单文件是给人双击打开的，不是给 CDN 托管的）；
 *   - 不改业务代码，只在文件末尾追加「导出 getter」，getter 保证 live binding 语义；
 *   - 三个运行时垫片（data json 的 fetch、skin css 的 link 镜像）都在 IIFE 顶部，
 *     业务代码里没有任何单文件专属分支。
 *
 * 已知边界：
 *   - file:// 下 IndexedDB 不可靠（Safari 基本不给），所以单文件是「演示/分享」形态，
 *     不能当存档载体。这是形态本身的限制，不是打包器的 bug。
 *   - 皮肤样式：单文件里没有 css/skins/ 目录，所以镜像成 <style>；
 *     只有脚本里出现过的皮肤文件才会生效，目前 css/skins 下只有一份。
 *   - 产出约 1.5 MB 明文 HTML，不做压缩。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const OUT_DIR = path.join(ROOT, 'dist');
const OUT_FILE = path.join(OUT_DIR, 'unrequited-single.html');
const OUT_FILE_DEBUG = path.join(OUT_DIR, 'unrequited-single-debug.html');

const ENTRIES = ['js/main.js', 'js/components/MusicPlayer.js'];
const CSS_ORDER = [
  'css/global.css',
  'css/themes.css',
  'css/components.css',
  'css/sticker.css',
  'css/animations.css',
  'css/music-player.css'
];
const DATA_FILES = [
  'data/healingQuotes.json',
  'data/tarot.json',
  'data/lenormand.json',
  'data/astroDice.json',
  'data/spreads.json'
];
const SKIN_DIR = 'css/skins';

/* ==========================================================================
 * 1. 扫描器：把字符串/模板/注释/正则字面量抹成空格，位置与原文一一对应
 *    这样可以用正则在「掩码」上找语句，再回原文取真实的字符串内容。
 *
 *    模板字符串必须理解 ${}：本仓库的 HTML 模板里嵌套了反引号，
 *    简单「跳到下一个反引号」会提前结束，把后面成片的代码当成字符串抹掉，
 *    结果就是 export 漏改（这个 bug 真出现过，3 个 export function 被吞）。
 * ========================================================================== */

function mask(src) {
  const out = new Array(src.length);
  const n = src.length;
  let i = 0;
  let prev = '';

  const blank = (a, b) => {
    for (let k = a; k < b; k++) out[k] = src[k] === '\n' ? '\n' : ' ';
  };

  /** '...' / "..."：不跨行 */
  function skipSimpleString(j) {
    const q = src[j];
    let k = j + 1;
    while (k < n) {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === q) { k++; break; }
      if (src[k] === '\n') break;
      k++;
    }
    return k;
  }

  /** ${ ... } 里的表达式：扫到配对的 '}'，中间可能夹字符串、模板、注释、嵌套花括号 */
  function skipInterp(k) {
    let depth = 1;
    while (k < n && depth > 0) {
      const c = src[k];
      if (c === '\\') { k += 2; continue; }
      if (c === '"' || c === "'") { k = skipSimpleString(k); continue; }
      if (c === '`') { k = skipTemplate(k); continue; }
      if (c === '/' && src[k + 1] === '/') {
        const e = src.indexOf('\n', k);
        k = e === -1 ? n : e;
        continue;
      }
      if (c === '/' && src[k + 1] === '*') {
        const e = src.indexOf('*/', k + 2);
        k = e === -1 ? n : e + 2;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') { depth--; k++; continue; }
      k++;
    }
    return k;
  }

  /** `...`：支持 ${} 插值，插值里可以再套模板 */
  function skipTemplate(j) {
    let k = j + 1;
    while (k < n) {
      const c = src[k];
      if (c === '\\') { k += 2; continue; }
      if (c === '`') { k++; break; }
      if (c === '$' && src[k + 1] === '{') { k = skipInterp(k + 2); continue; }
      k++;
    }
    return k;
  }

  function skipRegex(j) {
    let k = j + 1;
    let inClass = false;
    while (k < n) {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === '[') inClass = true;
      else if (src[k] === ']') inClass = false;
      else if (src[k] === '/' && !inClass) { k++; break; }
      else if (src[k] === '\n') break;
      k++;
    }
    return k;
  }

  const REGEX_PRECEDERS = ['return', 'typeof', 'instanceof', 'in', 'of', 'case',
    'do', 'else', 'void', 'delete', 'new', 'throw'];

  /** '/' 是除号还是正则开头：看前一个有效字符，或前一个标识符是不是关键字 */
  function regexAllowed() {
    if (prev === '' || '(,=:[!&|?{};+-*%~^<>'.indexOf(prev) !== -1) return true;
    let k = i - 1;
    while (k >= 0 && /\s/.test(src[k])) k--;
    const end = k;
    while (k >= 0 && /[\w$]/.test(src[k])) k--;
    return REGEX_PRECEDERS.indexOf(src.slice(k + 1, end + 1)) !== -1;
  }

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];

    if (c === '/' && d === '/') {
      const e = src.indexOf('\n', i);
      const j = e === -1 ? n : e;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      const j = e === -1 ? n : e + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && regexAllowed()) {
      const j = skipRegex(i);
      blank(i, j);
      i = j;
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'") {
      const j = skipSimpleString(i);
      blank(i, j);
      i = j;
      prev = c;
      continue;
    }
    if (c === '`') {
      const j = skipTemplate(i);
      blank(i, j);
      i = j;
      prev = '`';
      continue;
    }
    out[i] = c;
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') prev = c;
    i++;
  }
  return out.join('');
}

function readLiteral(src, pos) {
  const q = src[pos];
  let j = pos + 1;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === q) break;
    if (src[j] === '\n') break;
    j++;
  }
  return { value: src.slice(pos + 1, j), end: j + 1 };
}

/** 从 pos 起找语句结尾（深度 0 的 ';'，找不到就退到行尾）。 */
function statementEnd(mk, pos) {
  let depth = 0;
  for (let i = pos; i < mk.length; i++) {
    const c = mk[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) return i + 1;
    else if (c === '\n' && depth === 0) return i + 1;
  }
  return mk.length;
}

function matchBrace(mk, pos) {
  let depth = 0;
  for (let i = pos; i < mk.length; i++) {
    if (mk[i] === '{') depth++;
    else if (mk[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error('花括号不配对 @' + pos);
}

/* ==========================================================================
 * 2. 定位 import / export / 动态 import
 * ========================================================================== */

function findImports(src, mk) {
  const found = [];
  const re = /^import\b/gm;
  let m;
  while ((m = re.exec(mk))) {
    const start = m.index;
    const end = statementEnd(mk, start);
    // 语句里最后一对引号就是 specifier
    let specAt = -1;
    for (let i = end - 1; i > start; i--) {
      if (src[i] === '"' || src[i] === "'") {
        const q = src[i];
        let k = i - 1;
        while (k > start && src[k] !== q) k--;
        if (k > start) { specAt = k; break; }
      }
    }
    if (specAt < 0) continue;
    const lit = readLiteral(src, specAt);
    const clause = src.slice(start + 'import'.length, specAt).replace(/\bfrom\s*$/, '').trim();
    found.push({ start, end, spec: lit.value, clause });
  }
  return found;
}

function findDynamicImports(src, mk) {
  const found = [];
  const re = /\bimport\s*\(/g;
  let m;
  while ((m = re.exec(mk))) {
    let p = m.index + m[0].length;
    while (p < src.length && (src[p] === ' ' || src[p] === '\t')) p++;
    if (src[p] !== '"' && src[p] !== "'") continue;
    const lit = readLiteral(src, p);
    let q = lit.end;
    while (q < src.length && (src[q] === ' ' || src[q] === '\t')) q++;
    if (src[q] !== ')') continue;
    found.push({ start: m.index, end: q + 1, spec: lit.value });
  }
  return found;
}

function findExports(src, mk) {
  const found = [];
  const re = /^export\b/gm;
  let m;
  while ((m = re.exec(mk))) {
    const start = m.index;
    let p = start + 'export'.length;
    while (p < mk.length && (mk[p] === ' ' || mk[p] === '\t')) p++;

    // export { a as b, c as default }
    if (mk[p] === '{') {
      const close = matchBrace(mk, p);
      const inner = src.slice(p + 1, close);
      const after = mk.slice(close + 1, close + 40);
      if (/^\s*from\b/.test(after)) {
        throw new Error('暂不支持 re-export：' + src.slice(start, close + 20));
      }
      const end = statementEnd(mk, close);
      const names = inner.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
        const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
        if (!mm) throw new Error('看不懂的 export 列表项：' + entry);
        return { local: mm[1], exported: mm[2] || mm[1] };
      });
      found.push({ kind: 'list', start, end, names });
      continue;
    }

    // export async function / export function / export class
    const decl = /^(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/.exec(mk.slice(p, p + 200));
    if (decl) {
      found.push({ kind: 'decl', start, end: start + 'export'.length, name: decl[1] });
      continue;
    }

    // export const/let/var X = ...（也支持解构）
    const v = /^(const|let|var)\s+/.exec(mk.slice(p, p + 20));
    if (v) {
      const after = p + v[0].length;
      let names = [];
      if (mk[after] === '{' || mk[after] === '[') {
        const close = matchBrace(mk, after);
        const inner = src.slice(after + 1, close);
        names = inner.split(',').map(s => s.trim().split(':').pop().trim())
          .map(s => s.replace(/\.\.\./, '').trim())
          .filter(s => /^[A-Za-z_$][\w$]*$/.test(s));
      } else {
        const idm = /^([A-Za-z_$][\w$]*)/.exec(mk.slice(after, after + 200));
        if (!idm) throw new Error('看不懂的 export var 形态：' + src.slice(start, start + 80));
        names = [idm[1]];
      }
      found.push({ kind: 'decl', start, end: start + 'export'.length, names });
      continue;
    }

    throw new Error('看不懂的 export 形态：' + src.slice(start, start + 80).replace(/\n/g, ' '));
  }
  return found;
}

/* ==========================================================================
 * 3. 模块图
 * ========================================================================== */

function resolveSpec(fromRel, spec) {
  return './' + path.posix.normalize(
    path.posix.join(path.posix.dirname(fromRel), spec)
  ).replace(/^\.\//, '');
}

function modGraph() {
  const graph = {};
  const order = [];
  function walk(rel) {
    if (graph[rel]) return;
    graph[rel] = [];
    order.push(rel);
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) throw new Error('导入的文件不存在：' + rel);
    const src = fs.readFileSync(abs, 'utf8');
    const mk = mask(src);
    const specs = findImports(src, mk).map(x => x.spec)
      .concat(findDynamicImports(src, mk).map(x => x.spec));
    for (const s of specs) {
      if (!/^\.\.?\//.test(s)) throw new Error(rel + ' 里有非相对 import：' + s);
      const target = resolveSpec(rel, s);
      graph[rel].push(target);
      walk(target);
    }
  }
  ENTRIES.forEach(walk);
  return { graph, order };
}

/* ==========================================================================
 * 4. 改写单个模块
 * ========================================================================== */

function rewriteModule(rel, id, idOf) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const mk = mask(src);

  const edits = [];
  const head = [];
  const getters = [];

  // --- import ---
  for (const imp of findImports(src, mk)) {
    const tid = idOf[resolveSpec(rel, imp.spec)];
    const clause = imp.clause;
    if (!clause) { head.push(`__req(${tid});`); continue; }

    if (clause.startsWith('*')) {
      const nm = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
      head.push(`const ${nm[1]} = __req(${tid});`);
    } else if (clause.startsWith('{')) {
      const inner = clause.slice(1, clause.lastIndexOf('}'));
      const binds = inner.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
        const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
        if (!mm) throw new Error(rel + ' 看不懂的 import 列表项：' + entry);
        return mm[2] ? `${mm[1]}: ${mm[2]}` : mm[1];
      });
      head.push(`const { ${binds.join(', ')} } = __req(${tid});`);
    } else {
      const defName = /^([A-Za-z_$][\w$]*)/.exec(clause)[1];
      head.push(`const ${defName} = __req(${tid})['default'];`);
      const tail = clause.slice(defName.length).trim().replace(/^,/, '').trim();
      if (tail.startsWith('{')) {
        const inner = tail.slice(1, tail.lastIndexOf('}'));
        const binds = inner.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
          const mm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
          return mm[2] ? `${mm[1]}: ${mm[2]}` : mm[1];
        });
        head.push(`const { ${binds.join(', ')} } = __req(${tid});`);
      } else if (tail.startsWith('*')) {
        const nm = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(tail);
        head.push(`const ${nm[1]} = __req(${tid});`);
      }
    }
    edits.push({ start: imp.start, end: imp.end, text: '' });
  }

  // --- 动态 import ---
  for (const dyn of findDynamicImports(src, mk)) {
    const tid = idOf[resolveSpec(rel, dyn.spec)];
    edits.push({ start: dyn.start, end: dyn.end, text: `__dyn(${tid})` });
  }

  // --- export ---
  for (const exp of findExports(src, mk)) {
    if (exp.kind === 'list') {
      for (const n of exp.names) {
        getters.push(`__exp('${n.exported}', function () { return ${n.local}; });`);
      }
    } else {
      const names = exp.name ? [exp.name] : exp.names;
      for (const n of names) {
        getters.push(`__exp('${n}', function () { return ${n}; });`);
      }
    }
    edits.push({ start: exp.start, end: exp.end, text: '' });
  }

  edits.sort((a, b) => a.start - b.start);
  let body = '';
  let cursor = 0;
  for (const e of edits) {
    body += src.slice(cursor, e.start) + e.text;
    cursor = e.end;
  }
  body += src.slice(cursor);

  const code = [
    `__def(${id}, function (__exports, __req, __exp, __dyn) {`,
    "'use strict';",
    ...head,
    body,
    ...getters,
    '});'
  ].join('\n');

  return { code, exportsCount: getters.length, imports: head.length };
}

/* --------------------------------------------------------------------------
 * 诊断面板：只在 --debug 时注入。
 * 目的：单文件是拿给「不懂 F12」的人双击打开的，出错必须看得见。
 * 它能回答两个问题：
 *   1. 回复定时器到底有没有被排上（>1s 的 setTimeout 会被记下来）
 *   2. 排上了之后是不是回调里抛错（error / unhandledrejection / console.error）
 * ------------------------------------------------------------------------ */
function diagRuntime() {
  return `
/* ---------- 诊断面板（--debug 专用，不进正式产物） ---------- */
(function () {
  var box = document.createElement('div');
  box.id = '__diag';
  box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:44vh;overflow:auto;z-index:2147483647;'
    + 'background:rgba(10,10,12,.95);color:#e8e8ea;padding:8px 10px;border-top:1px solid #444;'
    + 'font:12px/1.55 ui-monospace,Consolas,Menlo,monospace;white-space:pre-wrap;';
  var head = document.createElement('div');
  head.textContent = '诊断面板（双击收起）· 复现问题后再截这个面板';
  head.style.cssText = 'color:#9ad;margin-bottom:6px;font-weight:600;';
  box.appendChild(head);
  var logEl = document.createElement('div');
  box.appendChild(logEl);

  function add(kind, text) {
    var line = document.createElement('div');
    line.textContent = '[' + kind + '] ' + text;
    line.style.color = kind === 'error' ? '#ff8a8a' : (kind === 'timer' ? '#8ad4ff' : '#c8c8cc');
    logEl.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }
  window.__diag = add;

  function mount() { try { document.body.appendChild(box); } catch (e) {} }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
  box.addEventListener('dblclick', function () { box.style.display = 'none'; });

  window.addEventListener('error', function (e) {
    var where = e.filename ? ' @' + String(e.filename).split('/').pop() + ':' + e.lineno : '';
    var st = e.error && e.error.stack ? '\\n' + String(e.error.stack).split('\\n').slice(0, 4).join('\\n') : '';
    add('error', (e.message || 'error') + where + st);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    add('error', 'Promise 拒绝: ' + ((r && (r.message || r)) || String(r))
      + (r && r.stack ? '\\n' + String(r.stack).split('\\n').slice(0, 4).join('\\n') : ''));
  });

  var origSetTimeout = window.setTimeout;
  window.setTimeout = function (fn, delay) {
    if (typeof delay === 'number' && delay >= 1000) {
      add('timer', 'setTimeout ' + Math.round(delay / 1000) + 's 已排上');
    }
    return origSetTimeout.apply(window, arguments);
  };

  var origError = console.error, origWarn = console.warn;
  console.error = function () {
    try { add('error', Array.prototype.join.call(arguments, ' ')); } catch (x) {}
    return origError.apply(console, arguments);
  };
  console.warn = function () {
    try { add('warn', Array.prototype.join.call(arguments, ' ')); } catch (x) {}
    return origWarn.apply(console, arguments);
  };
})();
`;
}

/* ==========================================================================
 * 5. 组装 HTML
 * ========================================================================== */

function jsonForInline(value) {
  // 防止内联 JSON 里出现 </script>
  return JSON.stringify(value).replace(/<\/script/gi, '<\\/script');
}

function build(opts) {
  const debug = !!(opts && opts.debug);
  const { graph, order } = modGraph();
  const idOf = {};
  order.forEach((rel, i) => { idOf[rel] = i; });

  const report = { modules: order.length, exports: 0, imports: 0, skins: 0, bytes: 0 };
  const parts = [];
  for (const rel of order) {
    const r = rewriteModule(rel, idOf[rel], idOf);
    report.exports += r.exportsCount;
    report.imports += r.imports;
    parts.push(`/* ---- ${rel} ---- */\n${r.code}`);
  }

  const css = CSS_ORDER
    .map(rel => `/* ${rel} */\n` + fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    .join('\n');

  const dataMap = {};
  for (const rel of DATA_FILES) {
    dataMap['./' + rel] = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  }

  const skinMap = {};
  for (const f of fs.readdirSync(path.join(ROOT, SKIN_DIR)).filter(x => x.endsWith('.css'))) {
    skinMap[`${SKIN_DIR}/${f}`] = fs.readFileSync(path.join(ROOT, SKIN_DIR, f), 'utf8');
  }
  report.skins = Object.keys(skinMap).length;

  const iconSvg = 'data:image/svg+xml;base64,' +
    Buffer.from(fs.readFileSync(path.join(ROOT, 'icons/icon.svg'))).toString('base64');
  const applePng = 'data:image/png;base64,' +
    Buffer.from(fs.readFileSync(path.join(ROOT, 'icons/apple-touch-icon-180.png'))).toString('base64');

  const runtime = `
/* ---------- 单文件运行时垫片 ---------- */
var __DATA = ${jsonForInline(dataMap)};
var __SKINS = ${jsonForInline(skinMap)};

// data/*.json：原本是 fetch('./data/x.json')，这里直接从内存返回
var __origFetch = window.fetch ? window.fetch.bind(window) : null;
window.fetch = function (input, init) {
  try {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var m = /\\.?\\/?data\\/[A-Za-z0-9_.-]+\\.json/.exec(url);
    if (m) {
      var key = m[0].charAt(0) === '.' ? m[0] : './' + m[0];
      var payload = __DATA[key] || __DATA[m[0]];
      if (payload) {
        return Promise.resolve(new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
    }
  } catch (e) { /* 落到原生 fetch */ }
  if (!__origFetch) return Promise.reject(new Error('fetch 不可用：' + input));
  return __origFetch(input, init);
};

// css/skins/*.css：业务代码创建 <link href="css/skins/x.css">。单文件里没有这个目录，
// 所以镜像一份 <style>，link 本身留着，让原逻辑照常增删。
function __syncSkin() {
  var link = document.getElementById('active-call-skin-css');
  var style = document.getElementById('single-skin-css');
  var href = link ? (link.getAttribute('href') || '') : '';
  var css = __SKINS[href] || __SKINS['./' + href];
  if (!css) {
    if (style) style.remove();
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = 'single-skin-css';
    document.head.appendChild(style);
  }
  style.textContent = css;
}
if (typeof MutationObserver === 'function') {
  new MutationObserver(__syncSkin).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'id']
  });
}

/* ---------- 最小模块系统 ---------- */
var __defs = [];
var __cache = [];

function __def(id, fn) { __defs[id] = fn; }

function __req(id) {
  if (__cache[id]) return __cache[id];
  var exports = __cache[id] = {};
  var f = __defs[id];
  if (!f) throw new Error('模块未注册：' + id);
  f(exports, __req, function (name, getter) {
    Object.defineProperty(exports, name, { enumerable: true, get: getter });
  }, function (depId) {
    return new Promise(function (resolve, reject) {
      try { resolve(__req(depId)); } catch (e) { reject(e); }
    });
  });
  return exports;
}
`;

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const metaKeep = (html.match(/[ \t]*<meta[^>]*>\n/g) || []).join('').trimEnd();
  const title = (/<title>([\s\S]*?)<\/title>/.exec(html) || [])[1] || 'Unrequited';
  const bodyAttrs = (/<body([^>]*)>/.exec(html) || [])[1] || '';

  const out = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
${metaKeep}
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="${iconSvg}">
  <link rel="apple-touch-icon" href="${applePng}">
  <style>
${css}
  </style>
</head>
<body${bodyAttrs}>
  <div id="app"></div>
  <div id="global-call-overlay"></div>
  <script>
(function () {
'use strict';
${debug ? diagRuntime() : ''}
${runtime}
${parts.join('\n\n')}

/* ---------- 入口 ---------- */
__req(${idOf[ENTRIES[0]]});
__req(${idOf[ENTRIES[1]]});
})();
  </script>
</body>
</html>
`;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const target = debug ? OUT_FILE_DEBUG : OUT_FILE;
  fs.writeFileSync(target, out, 'utf8');
  report.bytes = Buffer.byteLength(out, 'utf8');

  return { html: out, report, count: order.length, file: target, debug };
}

/* ==========================================================================
 * 6. 自检：语法、残留 import/export、资源齐全
 * ========================================================================== */

function verify(html) {
  const problems = [];
  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
  if (!scriptMatch) return ['产物里找不到内联 <script>'];
  const code = scriptMatch[1];

  try {
    // 只编译不执行：语法错会在这里抛
    // eslint-disable-next-line no-new-func
    new Function(code);
  } catch (e) {
    problems.push('内联脚本语法错误：' + e.message);
  }

  const mk = mask(code);
  if (/^import\b/m.test(mk)) problems.push('仍有未改写的 import 语句');
  if (/^export\b/m.test(mk)) problems.push('仍有未改写的 export 语句');
  if (/\bimport\s*\(/.test(mk)) problems.push('仍有未改写的动态 import()');

  for (const rel of DATA_FILES) {
    if (!html.includes('"./' + rel + '"')) problems.push('data 未内联：' + rel);
  }

  return problems;
}

/* ==========================================================================
 * 入口
 * ========================================================================== */

function main() {
  const debug = process.argv.indexOf('--debug') !== -1;
  let built;
  try {
    built = build({ debug });
  } catch (e) {
    console.error('打包失败：' + e.message);
    process.exit(1);
  }

  const problems = verify(built.html);
  const r = built.report;

  console.log('  模式：' + (debug ? 'DEBUG（带诊断面板）' : '正式'));
  console.log('  模块：' + built.count + ' 个（含入口 2 个）');
  console.log('  import 改写：' + r.imports + ' 条 / export getter：' + r.exports + ' 个');
  console.log('  CSS：' + CSS_ORDER.length + ' 个 / data：' + DATA_FILES.length + ' 个 / skin：' + r.skins + ' 个');
  console.log('  产物：' + path.relative(ROOT, built.file).replace(/\\/g, '/') + '  ' + (r.bytes / 1024).toFixed(0) + ' KB');

  if (problems.length) {
    console.error('\nFAIL —— ' + problems.length + ' 个问题：');
    problems.forEach(p => console.error('  - ' + p));
    process.exit(1);
  }
  console.log('\nSINGLE FILE OK');
}

if (require.main === module) main();

// 供诊断脚本复用扫描器（不触发打包）
module.exports = {
  mask, readLiteral, statementEnd, matchBrace,
  findImports, findDynamicImports, findExports,
  modGraph, build, verify, OUT_FILE
};
