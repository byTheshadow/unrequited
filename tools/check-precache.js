#!/usr/bin/env node
/* Unrequited · 恋恋不忘 —— PWA 静态一致性检查（无浏览器也能跑）
 *
 * 用法：
 *   node tools/check-precache.js            检查，退出码 0 = 全过，1 = 有问题（详情打到 stderr）
 *   node tools/check-precache.js --print    额外打印「应该写进 sw.js PRECACHE 的清单」
 *
 * 查的是「漏一个就白屏」这类错误：
 *   1. index.html 直接加载的 css / script / img / icon / manifest
 *   2. 从两个入口脚本出发、按 import 递归出去的模块闭包（静态 from + 动态 import()）
 *   3. 模块图里看不见的运行时依赖：
 *        - fetch('./data/*.json') 的 5 个数据文件
 *        - callManager.js 用模板字符串注入的 css/skins/*.css（整目录）
 *   4. sw.js 的 PRECACHE 与上面两边双向对齐，且每条都在磁盘上真实存在
 *   5. 缓存名版本化、install/activate/fetch 的行为约束、不许 skipWaiting / clients.claim
 *   6. manifest 的 id / start_url / scope / 图标，apple-touch-icon 是否真无 alpha
 *   7. .nojekyll 必须在、package.json 必须不在
 *
 * 之所以要静态检查：SW 漏一个文件不是 404，是整页白屏 —— 12 条路由全是按需 import()。
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.dirname(__dirname);
var problems = [];
var notes = [];

/* ---------- 小工具 ---------- */
function abs(rel) {
  return path.join(ROOT, rel.replace(/^\.\//, ''));
}
function read(rel) {
  return fs.readFileSync(abs(rel), 'utf8');
}
function exists(rel) {
  if (rel === './') return true;
  return fs.existsSync(abs(rel));
}
function uniq(list) {
  return list.filter(function (v, i) { return list.indexOf(v) === i; });
}
function listDir(relDir, ext) {
  var dir = abs(relDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(function (f) { return !ext || f.slice(-ext.length) === ext; })
    .sort()
    .map(function (f) { return './' + relDir.replace(/^\.\//, '') + '/' + f; });
}

/* ---------- 源码扫描 ---------- */

// 去掉注释（字符串、模板、正则字面量原样保留，供后续判断）
function stripComments(src) {
  var out = [];
  var i = 0;
  var n = src.length;
  var prev = '';

  function regexAllowed() {
    return prev === '' || '(,=:[!&|?{};+-*%~^<>'.indexOf(prev) !== -1;
  }

  while (i < n) {
    var c = src[i];
    var d = src[i + 1];

    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out.push(' ');
      continue;
    }
    // 正则字面量：不然 /^https?:\/\// 里的 // 会被当成注释
    if (c === '/' && regexAllowed()) {
      i = skipRegex(src, i);
      out.push(' ');
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      var end = skipString(src, i);
      out.push(src.slice(i, end));
      prev = c;
      i = end;
      continue;
    }

    out.push(c);
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') prev = c;
    i++;
  }
  return out.join('');
}

function skipString(src, i) {
  var quote = src[i];
  var j = i + 1;
  var n = src.length;
  while (j < n) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === quote) { j++; break; }
    if (quote !== '`' && src[j] === '\n') break;
    j++;
  }
  return j;
}

function skipRegex(src, i) {
  var j = i + 1;
  var n = src.length;
  var inClass = false;
  while (j < n) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === '[') inClass = true;
    else if (src[j] === ']') inClass = false;
    else if (src[j] === '/' && !inClass) { j++; break; }
    else if (src[j] === '\n') break;
    j++;
  }
  return j;
}

var REGEX_PRECEDERS = ['return', 'typeof', 'instanceof', 'in', 'of', 'case', 'do', 'else', 'void', 'delete', 'new', 'throw'];

// 抓 import / export-from 的 specifier，并收集所有字符串字面量
function scan(code) {
  var specs = [];
  var strings = [];
  var dynamicTemplate = false;
  var n = code.length;
  var i = 0;
  var prev = '';
  var lastWord = '';

  function isIdStart(c) { return /[A-Za-z_$]/.test(c); }
  function isId(c) { return /[A-Za-z0-9_$]/.test(c); }
  function isSpace(c) { return c === ' ' || c === '\t' || c === '\n' || c === '\r'; }
  function skipSpace() { while (i < n && isSpace(code[i])) i++; }

  function regexAllowed() {
    if (prev === '' || '(,=:[!&|?{};+-*%~^<>'.indexOf(prev) !== -1) return true;
    return REGEX_PRECEDERS.indexOf(lastWord) !== -1;
  }

  // i 指向引号；读完整个字面量，返回内容，i 移到引号之后
  function readLiteral() {
    var q = code[i];
    var j = i + 1;
    var buf = '';
    var interp = false;
    while (j < n && code[j] !== q) {
      if (code[j] === '\\') { buf += code[j + 1] || ''; j += 2; continue; }
      if (q === '`' && code[j] === '$' && code[j + 1] === '{') interp = true;
      buf += code[j];
      j++;
    }
    i = j + 1;
    strings.push(buf);
    return { value: buf, interpolated: interp, template: q === '`' };
  }

  function handleImport() {
    skipSpace();
    if (code[i] === '.') { i++; while (i < n && isId(code[i])) i++; prev = 'a'; return; } // import.meta
    if (code[i] === '(') {
      i++;
      skipSpace();
      var c = code[i];
      if (c === '"' || c === "'" || c === '`') {
        var lit = readLiteral();
        if (lit.interpolated) { dynamicTemplate = true; return; }
        specs.push(lit.value);
      }
      prev = ')';
      return;
    }
    // import <clause> from '<spec>'  /  import '<spec>'
    var guard = 0;
    while (i < n && guard++ < 400) {
      skipSpace();
      var ch = code[i];
      if (ch === '"' || ch === "'") { specs.push(readLiteral().value); prev = "'"; return; }
      if (ch === ';' || ch === '(' || ch === ')') { prev = ch; return; }
      if (isIdStart(ch)) { while (i < n && isId(code[i])) i++; continue; }
      i++;
    }
  }

  function handleExport() {
    var guard = 0;
    var sawFrom = false;
    while (i < n && guard++ < 400) {
      skipSpace();
      var ch = code[i];
      if (ch === '"' || ch === "'") {
        var lit = readLiteral();
        if (sawFrom) specs.push(lit.value);
        prev = "'";
        return;
      }
      if (ch === ';') { prev = ';'; return; }
      if (isIdStart(ch)) {
        var j = i;
        while (j < n && isId(code[j])) j++;
        var word = code.slice(i, j);
        i = j;
        if (word === 'from') sawFrom = true;
        else if (['default', 'function', 'class', 'const', 'let', 'var'].indexOf(word) !== -1) { prev = 'a'; return; }
        continue;
      }
      i++;
    }
  }

  while (i < n) {
    var c = code[i];

    if (c === '/' && regexAllowed()) { i = skipRegex(code, i); prev = '/'; continue; }
    if (c === '"' || c === "'" || c === '`') { readLiteral(); prev = c; continue; }

    if (isIdStart(c)) {
      var j = i;
      while (j < n && isId(code[j])) j++;
      var word = code.slice(i, j);
      i = j;
      lastWord = word;
      if (word === 'import') handleImport();
      else if (word === 'export') handleExport();
      else prev = 'a';
      continue;
    }

    if (!isSpace(c)) prev = c;
    i++;
  }
  return { specs: specs, strings: strings, dynamicTemplate: dynamicTemplate };
}

/* ---------- 1. index.html 里真正加载的资源 ---------- */
var html = read('index.html');
var pageAssets = [];

[
  /<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g,
  /<script[^>]*\bsrc="([^"]+)"/g,
  /<img[^>]*\bsrc="([^"]+)"/g,
  /<link[^>]*rel="icon"[^>]*href="([^"]+)"/g,
  /<link[^>]*rel="manifest"[^>]*href="([^"]+)"/g
].forEach(function (re) {
  var m;
  while ((m = re.exec(html))) pageAssets.push(m[1]);
});
pageAssets = uniq(pageAssets);

var entryScripts = uniq((html.match(/<script[^>]*\bsrc="[^"]+"/g) || []).map(function (tag) {
  return /src="([^"]+)"/.exec(tag)[1];
}));
if (entryScripts.length !== 2) {
  problems.push('index.html 应有 2 个 module 入口（main.js + MusicPlayer.js），实测 ' + entryScripts.length);
}

/* ---------- 2. manifest（后面图标要进 required，所以先解析） ---------- */
var manifestRel = './manifest.json';
var manifest = { icons: [] };
if (!exists(manifestRel)) {
  problems.push('缺少 manifest.json');
} else {
  try {
    manifest = JSON.parse(read('manifest.json'));
  } catch (err) {
    problems.push('manifest.json 不是合法 JSON：' + err.message);
  }
}
if (manifest.start_url !== './') problems.push('manifest.start_url 必须是 "./"，当前：' + manifest.start_url);
if (manifest.scope !== './') problems.push('manifest.scope 必须是 "./"，当前：' + manifest.scope);
if (manifest.id !== './') problems.push('manifest.id 必须是 "./"，当前：' + manifest.id);
if (manifest.display !== 'standalone') problems.push('manifest.display 必须是 "standalone"');

/* ---------- 3. apple-touch-icon ---------- */
var appleHref = (function () {
  var m = /<link[^>]*rel="apple-touch-icon"[^>]*href="([^"]+)"/.exec(html);
  return m ? m[1] : null;
})();

/* ---------- 4. 模块闭包 ---------- */
var modules = [];
var allStrings = [];

function resolveSpec(fromFile, spec) {
  if (!/^\.\.?\//.test(spec)) return null;
  return './' + path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec)).replace(/^\.\//, '');
}

function walkModule(rel, seen) {
  if (seen.indexOf(rel) !== -1) return;
  seen.push(rel);
  modules.push(rel);
  if (!exists(rel)) {
    problems.push('import 指向的文件不存在：' + rel);
    return;
  }
  var found = scan(stripComments(read(rel)));
  allStrings = allStrings.concat(found.strings);
  if (found.dynamicTemplate) {
    problems.push(rel + ' 用了带插值的动态 import()，静态清单无法保证覆盖');
  }
  found.specs.forEach(function (spec) {
    var target = resolveSpec(rel, spec);
    if (target) walkModule(target, seen);
    else problems.push(rel + ' 里有非相对 import（断网会白屏）：' + spec);
  });
}

var seenAll = [];
entryScripts.forEach(function (ref) { walkModule(ref, seenAll); });
modules = uniq(modules);

/* ---------- 5. 模块图看不见的运行时依赖 ---------- */
// 5a. fetch('./data/*.json')
var dataDeps = uniq(allStrings.filter(function (s) {
  return /^\.?\/?data\/[A-Za-z0-9_.-]+\.json$/.test(s);
}).map(function (s) { return './' + s.replace(/^\.?\//, ''); }));
dataDeps.forEach(function (d) { if (!exists(d)) problems.push('运行时数据文件不存在：' + d); });
listDir('data', '.json').forEach(function (f) {
  if (dataDeps.indexOf(f) === -1) {
    problems.push('data/ 下的文件没被任何源码引用，却也没法保证预缓存覆盖：' + f);
  }
});

// 5b. css/skins/*.css —— callManager.js 用 `css/skins/${skinId}.css` 注入
var hasSkinInjection = allStrings.some(function (s) {
  return /(^|\/)css\/skins\/\$\{[^}]+\}\.css$/.test(s);
});
if (!hasSkinInjection) problems.push('没找到 css/skins/${...}.css 的注入点，运行时样式清单会失真');
var skinDeps = listDir('css/skins', '.css');
if (!skinDeps.length) problems.push('css/skins/ 下没有任何 css');

/* ---------- 6. sw.js ---------- */
var swRaw = read('sw.js');
var swCode = stripComments(swRaw);

var cacheName = (function () {
  var m = /(?:var|const|let)\s+CACHE[A-Z_]*\s*=\s*'([^']+)'/.exec(swCode);
  return m ? m[1] : null;
})();
if (!cacheName) problems.push("sw.js 里找不到 const CACHE = '...'");
else if (!/^unrequited-shell-v\d+-\d{8}$/.test(cacheName)) {
  problems.push('缓存名必须是 unrequited-shell-v<整数>-<YYYYMMDD>，当前：' + cacheName);
}

var precacheBlock = (function () {
  var m = /(?:var|const|let)\s+PRECACHE\s*=\s*\[([\s\S]*?)\]/.exec(swCode);
  return m ? m[1] : null;
})();
var precache = [];
if (precacheBlock === null) {
  problems.push('sw.js 里找不到 PRECACHE 数组');
} else {
  if (/`/.test(precacheBlock)) problems.push('PRECACHE 不能是模板字符串，必须是固定的显式列表');
  if (/\.\.\./.test(precacheBlock)) problems.push('PRECACHE 不能展开（...），必须是固定的显式列表');
  if (/\+\s*'/.test(precacheBlock)) problems.push('PRECACHE 不能拼接，必须是固定的显式列表');
  var re = /'([^']+)'/g;
  var m;
  while ((m = re.exec(precacheBlock))) precache.push(m[1]);
}
precache = uniq(precache);

/* ---------- 7. 双向对齐 ---------- */
var required = uniq(
  ['./', './index.html'].concat(
    pageAssets,
    modules,
    dataDeps,
    skinDeps,
    (manifest.icons || []).map(function (i) { return i.src; }),
    appleHref ? [appleHref] : []
  )
);

required.forEach(function (ref) {
  if (precache.indexOf(ref) === -1) problems.push('页面/运行时需要但未预缓存：' + ref);
});
precache.forEach(function (entry) {
  if (!exists(entry)) problems.push('预缓存条目不存在于磁盘：' + entry);
  if (required.indexOf(entry) === -1) {
    problems.push('预缓存里有、但页面/模块图/运行时依赖都到不了（清单过期？）：' + entry);
  }
});

/* ---------- 8. sw.js 行为约束 ---------- */
if (/skipWaiting/.test(swCode)) {
  problems.push('sw.js 不许调 skipWaiting（正在等回讯的人不该被换掉资源）');
}
if (/clients\s*\.\s*claim/.test(swCode)) problems.push('sw.js 不许调 clients.claim');
if (!/addEventListener\(\s*'install'/.test(swCode)) problems.push('sw.js 缺少 install 处理');
if (!/addEventListener\(\s*'activate'/.test(swCode)) problems.push('sw.js 缺少 activate 处理');
if (!/addEventListener\(\s*'fetch'/.test(swCode)) problems.push('sw.js 缺少 fetch 处理（预缓存会永远读不到）');
if (!/caches\s*\.\s*delete/.test(swCode)) problems.push('sw.js 的 activate 里应删除旧缓存');
if (!/unrequited-shell-/.test(swCode)) problems.push('sw.js 的 activate 应按 unrequited-shell- 前缀清理旧缓存');
if (/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(swCode) || /\.catch\(\s*function\s*\(\s*\)\s*\{\s*\}\s*\)/.test(swCode)) {
  problems.push('sw.js 不许用空的 .catch() 吞掉安装失败（注册失败必须可观测）');
}
if (!/navigate/.test(swCode)) problems.push('sw.js 的 fetch 没有处理导航请求');
if (!/index\.html/.test(swCode)) problems.push('sw.js 的导航没有回落到 index.html');
if (!/(self\.)?location\.origin/.test(swCode)) problems.push('sw.js 的 fetch 没有判定同源（跨域应放行）');
if (!/caches\s*\.\s*match|cache\s*\.\s*match/.test(swCode)) problems.push('sw.js 的 fetch 没查缓存（cache-first）');
if (!/\.\s*put\(/.test(swCode)) problems.push('sw.js 的 fetch 没有把网络结果补写进缓存');

/* ---------- 9. manifest 图标完整性 ---------- */
(manifest.icons || []).forEach(function (icon) {
  if (!exists(icon.src)) problems.push('manifest 图标不存在：' + icon.src);
});
[['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']].forEach(function (want) {
  var hit = (manifest.icons || []).some(function (icon) {
    var purpose = String(icon.purpose || 'any');
    return icon.sizes === want[0] && purpose.indexOf(want[1]) !== -1;
  });
  if (!hit) problems.push('manifest 缺少 ' + want[0] + ' / purpose=' + want[1] + ' 的图标');
});

/* ---------- 10. apple-touch-icon：iOS 不吃带 alpha 的 PNG ---------- */
if (!appleHref) {
  problems.push('index.html 缺少 apple-touch-icon');
} else {
  if (/\.svg$/.test(appleHref)) problems.push('apple-touch-icon 必须是 PNG，不能是 svg');
  if (!exists(appleHref)) {
    problems.push('apple-touch-icon 文件不存在：' + appleHref);
  } else {
    var png = fs.readFileSync(abs(appleHref));
    var isPng = png.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!isPng) {
      problems.push('apple-touch-icon 不是 PNG：' + appleHref);
    } else {
      var colorType = png[25];
      if (colorType === 4 || colorType === 6) {
        problems.push('apple-touch-icon 不能带 alpha（色型 4/6），当前色型 ' + colorType);
      }
      var size = png.readUInt32BE(16) + 'x' + png.readUInt32BE(20);
      if (size !== '180x180') problems.push('apple-touch-icon 尺寸应为 180x180，当前 ' + size);
    }
  }
}

/* ---------- 11. 仓库卫生 ---------- */
if (!fs.existsSync(path.join(ROOT, '.nojekyll'))) problems.push('缺少 .nojekyll（GitHub Pages 会跑 Jekyll）');
if (fs.existsSync(path.join(ROOT, 'package.json'))) problems.push('PWA 阶段不许出现 package.json（构建链）');

/* ---------- 报告 ---------- */
var missing = required.filter(function (ref) { return precache.indexOf(ref) === -1; });
notes.unshift('index.html：入口 script ' + entryScripts.length + ' / 页面直连资源 ' + pageAssets.length +
  ' / 模块闭包 ' + modules.length);
notes.push('运行时依赖：data ' + dataDeps.length + ' / skin css ' + skinDeps.length);
notes.push('缓存名 ' + cacheName + '，PRECACHE ' + precache.length + ' 项');
notes.push('需要 ' + required.length + ' 项，未命中 ' + missing.length + ' 项');

notes.forEach(function (n) { console.log('  ' + n); });

if (process.argv.indexOf('--print') !== -1) {
  console.log('\nconst PRECACHE = [');
  required.slice().sort().forEach(function (ref) { console.log("  '" + ref + "',"); });
  console.log('];');
}

if (problems.length) {
  console.error('\nFAIL —— ' + problems.length + ' 个问题：');
  problems.forEach(function (p) { console.error('  - ' + p); });
  process.exit(1);
}

console.log('\nPRECACHE OK');
