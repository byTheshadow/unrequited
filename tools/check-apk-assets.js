#!/usr/bin/env node
/* Unrequited · 恋恋不忘 —— APK 资产清单一致性检查（没有 Gradle / Android SDK 也能跑）
 *
 * 用法：
 *   node tools/check-apk-assets.js             检查，退出码 0 = 全过，1 = 有问题
 *   node tools/check-apk-assets.js --print     打印「模拟出来的 assets 清单」
 *   node tools/check-apk-assets.js --negative  跑 3 个负例，确认这套检查真的会红
 *
 * 查的是「APK 里到底装了什么」这件事本身：
 *   1. 按 android/app/build.gradle.kts 里的 exclude(...) 列表，模拟一遍
 *      from(rootProject.file("..")) 的结果 —— 排除规则只有一个来源，不在本脚本里另抄；
 *   2. sw.js 必须不在结果里（铁律 2.3：WebView 里的 Service Worker 只会吃旧缓存）；
 *   3. index.html、js/vendor/dexie.mjs、data/*.json 5 个、css/**、js/** 必须都在；
 *   4. 结果里不许出现 android/、tools/、docs/、.git/、一些參考无需上传/；
 *   5. sw.js 的 PRECACHE 里每一项（除 './'）都必须在结果里 ——
 *      网页能离线跑的东西，APK 里也必须都在。
 *
 * 关于「复用 check-precache.js 的 PRECACHE 解析」：那个脚本是顶层直接执行的
 * （require 它会顺带跑完整套检查并 process.exit），所以这里按同一套正则解析，
 * 不 require 它。
 *
 * 关于模式匹配：Gradle 的 exclude 是 Ant 风格 —— '*' 不跨 '/'，'**' 跨目录。
 * 本脚本按这个语义实现（'*.md' 只匹配根目录）。仓库里没有深层 .md/.zip/.apk，
 * 所以「根目录限定」与「任意层」两种解释在本仓库得到的结果相同。
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.dirname(__dirname);
var GRADLE = path.join(ROOT, 'android', 'app', 'build.gradle.kts');
var SW = path.join(ROOT, 'sw.js');

var DATA_JSON = [
  'data/healingQuotes.json',
  'data/tarot.json',
  'data/lenormand.json',
  'data/astroDice.json',
  'data/spreads.json'
];

var FORBIDDEN_PREFIXES = ['android/', 'tools/', 'docs/', 'dist/', '.git/', '一些參考无需上传/'];

/* 这些目录不参与遍历（.git 太大），但必须被排除规则覆盖到 */
var WALK_SKIP = ['.git'];

/* ---------- 解析 android/app/build.gradle.kts 的排除表 ---------- */

function stripLineComments(src) {
  return src
    .split('\n')
    .map(function (line) {
      var i = line.indexOf('//');
      // 排除表里的注释都不含引号，直接截断即可
      return i === -1 ? line : line.slice(0, i);
    })
    .join('\n');
}

function parseGradle() {
  if (!fs.existsSync(GRADLE)) {
    throw new Error('找不到 ' + rel(GRADLE) + '（T2 的拷贝任务还没写？）');
  }
  var raw = fs.readFileSync(GRADLE, 'utf8');
  var code = stripLineComments(raw);

  if (!/from\(\s*rootProject\.file\(\s*"\.\."\s*\)\s*\)/.test(code)) {
    throw new Error('app/build.gradle.kts 里的拷贝任务来源不是仓库根：期望 from(rootProject.file(".."))');
  }

  var block = /tasks\.register<Copy>\(\s*"copyWebAssets"\s*\)\s*\{([\s\S]*?)\n\}/.exec(code);
  if (!block) {
    throw new Error('app/build.gradle.kts 里找不到 tasks.register<Copy>("copyWebAssets") { ... }');
  }

  var call = /exclude\(([\s\S]*?)\)/.exec(block[1]);
  if (!call) throw new Error('copyWebAssets 里找不到 exclude(...)');

  var excludes = [];
  var re = /"([^"]*)"|'([^']*)'/g;
  var m;
  while ((m = re.exec(call[1]))) {
    var p = m[1] !== undefined ? m[1] : m[2];
    if (p) excludes.push(p);
  }
  if (!excludes.length) throw new Error('copyWebAssets 的 exclude(...) 里一个模式都没解析到');

  return excludes;
}

/* ---------- Ant 风格 glob -> 正则 ---------- */

function patternToRegExp(pattern) {
  var p = pattern.replace(/\\/g, '/');
  if (p.charAt(0) === '/') p = p.slice(1);

  var out = '';
  for (var i = 0; i < p.length; i++) {
    var c = p.charAt(i);
    if (c === '*') {
      if (p.charAt(i + 1) === '*') {
        if (p.charAt(i + 2) === '/') {
          out += '(?:.*/)?';   // '**/' 可以是零层
          i += 2;
        } else {
          out += '.*';         // '**' 跨目录
          i += 1;
        }
      } else {
        out += '[^/]*';        // '*' 不跨目录
      }
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + out + '$');
}

/* ---------- 磁盘清单 + 模拟 ---------- */

function rel(abs) {
  return path.relative(ROOT, abs).replace(/\\/g, '/');
}

function listFiles() {
  var out = [];
  (function walk(dir, prefix) {
    var entries;
    try {
      entries = fs.readdirSync(dir);
    } catch (e) {
      return;
    }
    entries.forEach(function (name) {
      if (prefix === '' && WALK_SKIP.indexOf(name) !== -1) return;
      var abs = path.join(dir, name);
      var r = prefix === '' ? name : prefix + '/' + name;
      var st;
      try {
        st = fs.lstatSync(abs);
      } catch (e) {
        return;
      }
      if (st.isDirectory()) walk(abs, r);
      else out.push(r);
    });
  })(ROOT, '');
  return out.sort();
}

function simulate(opts) {
  var matchers = opts.excludes.map(patternToRegExp);
  var files = listFiles();

  if (opts.virtualRemove) {
    files = files.filter(function (f) { return opts.virtualRemove.indexOf(f) === -1; });
  }
  if (opts.virtualAdd) {
    files = files.concat(opts.virtualAdd).sort();
  }

  return files.filter(function (f) {
    for (var i = 0; i < matchers.length; i++) {
      if (matchers[i].test(f)) return false;
    }
    return true;
  });
}

/* ---------- 解析 sw.js 的 PRECACHE（与 check-precache.js 同一套正则） ---------- */

function readPrecache() {
  if (!fs.existsSync(SW)) return [];
  var src = fs.readFileSync(SW, 'utf8');
  var block = /(?:var|const|let)\s+PRECACHE\s*=\s*\[([\s\S]*?)\]/.exec(src);
  if (!block) return [];
  var list = [];
  var re = /'([^']+)'/g;
  var m;
  while ((m = re.exec(block[1]))) list.push(m[1]);
  return list.filter(function (v, i) { return list.indexOf(v) === i; });
}

/* ---------- 检查本体 ---------- */

function check(opts) {
  var problems = [];
  var assets = simulate(opts);
  var set = {};
  assets.forEach(function (f) { set[f] = true; });

  function need(f) {
    if (!set[f]) problems.push('assets 里缺少：' + f);
  }

  // 1. sw.js 不许进包
  if (set['sw.js']) {
    problems.push('assets 里有 sw.js —— WebView 里 SW 只会让 App 升级后继续吃旧缓存（铁律 2.3）');
  }
  if (!fs.existsSync(SW)) {
    problems.push('磁盘上没有 sw.js，第 1 条检查成了空转（负例会全绿，别删这个文件）');
  }

  // 2. 必须存在的关键资产
  need('index.html');
  need('manifest.json');
  need('js/vendor/dexie.mjs');
  DATA_JSON.forEach(need);

  // 3. css/** 与 js/** 的每一个文件都要在
  var onDisk = listFiles();
  onDisk.forEach(function (f) {
    if (/^css\//.test(f) || /^js\//.test(f)) need(f);
  });

  // 4. 不许出现的东西
  FORBIDDEN_PREFIXES.forEach(function (prefix) {
    var hits = assets.filter(function (f) { return f.indexOf(prefix) === 0; });
    if (hits.length) {
      problems.push('assets 里混进了 ' + prefix + ' 下的 ' + hits.length + ' 个文件（第一个：' + hits[0] + '）');
    }
  });
  if (!opts.excludes.some(function (p) { return p.indexOf('.git') === 0; })) {
    problems.push('排除表里没有 .git 相关规则（.git/ 会被整目录拷进 assets）');
  }

  // 5. PRECACHE 的每一项都得在包里
  var precache = readPrecache();
  if (!precache.length) problems.push('sw.js 里读不到 PRECACHE 数组');
  precache.forEach(function (entry) {
    if (entry === './') return;                      // './' 就是 index.html，上面已要求
    var rel = entry.replace(/^\.\//, '');
    if (!set[rel]) problems.push('PRECACHE 里有、assets 里没有：' + entry);
  });

  return { assets: assets, problems: problems, precache: precache, excludes: opts.excludes };
}

/* ---------- 输出 ---------- */

function report(result) {
  var excludes = result.excludes;
  console.log('  排除规则：' + excludes.length + ' 条（来源 android/app/build.gradle.kts）');
  console.log('  模拟 assets：' + result.assets.length + ' 个文件');
  console.log('  PRECACHE：' + result.precache.length + ' 项');

  if (!result.problems.length) {
    console.log('\nAPK ASSETS OK');
    return true;
  }
  console.error('\nFAIL —— ' + result.problems.length + ' 个问题：');
  result.problems.forEach(function (p) { console.error('  - ' + p); });
  return false;
}

/* ---------- 负例：证明确实会红 ---------- */

var NEGATIVE_CASES = [
  {
    name: '把 sw.js 放回 assets（从排除表里删掉 sw.js）',
    apply: function (opts) {
      opts.excludes = opts.excludes.filter(function (p) { return p !== 'sw.js'; });
      return opts;
    },
    expect: /sw\.js/
  },
  {
    name: '漏掉 data/tarot.json',
    apply: function (opts) {
      opts.virtualRemove = ['data/tarot.json'];
      return opts;
    },
    expect: /data\/tarot\.json/
  },
  {
    name: '不排除「一些參考无需上传/」',
    apply: function (opts) {
      opts.excludes = opts.excludes.filter(function (p) { return p.indexOf('一些參考无需上传') !== 0; });
      return opts;
    },
    expect: /一些參考无需上传/
  }
];

function runNegatives(baseExcludes) {
  var failed = 0;
  NEGATIVE_CASES.forEach(function (c, i) {
    var opts = c.apply({ excludes: baseExcludes.slice() });
    var result = check(opts);
    var text = result.problems.join('\n');
    var red = result.problems.length > 0 && c.expect.test(text);

    if (red) {
      var hit = result.problems.filter(function (p) { return c.expect.test(p); })[0];
      console.log('  [ok]   负例 ' + (i + 1) + ' 变红了：' + c.name);
      console.log('         -> ' + hit);
    } else {
      failed++;
      console.error('  [FAIL] 负例 ' + (i + 1) + ' 没变红：' + c.name +
        '（problems=' + result.problems.length + '）');
    }
  });

  if (failed) {
    console.error('\nNEGATIVE FAIL —— ' + failed + ' 个负例没被抓住，检查脚本是假绿的');
    return 1;
  }
  console.log('\nNEGATIVE OK —— ' + NEGATIVE_CASES.length + ' 个负例全部变红');
  return 0;
}

/* ---------- 入口 ---------- */

function main() {
  var argv = process.argv.slice(2);
  var excludes;
  try {
    excludes = parseGradle();
  } catch (err) {
    console.error('FAIL —— ' + err.message);
    process.exit(1);
  }

  if (argv.indexOf('--negative') !== -1) {
    console.log('负例自测：');
    var base = check({ excludes: excludes.slice() });
    if (base.problems.length) {
      console.error('先让正例全绿再跑负例（现在正例就是红的，负例没有意义）：');
      base.problems.forEach(function (p) { console.error('  - ' + p); });
      return 1;
    }
    return runNegatives(excludes);
  }

  var result = check({ excludes: excludes });

  if (argv.indexOf('--print') !== -1) {
    console.log('\n模拟 assets 清单：');
    result.assets.forEach(function (f) { console.log('  ' + f); });
    console.log('');
  }

  return report(result) ? 0 : 1;
}

process.exit(main());
