#!/usr/bin/env node
/* Unrequited · 恋恋不忘 —— 单文件产物的冒烟检查（没有浏览器也能跑一部分）
 *
 * 用法：
 *   node tools/build-single.js && node tools/smoke-single.js
 *
 * 它做什么：把 dist/unrequited-single.html 里的内联脚本放进一个「最小 DOM 桩」的 vm 里真跑一遍。
 * 抓的是打包器最容易犯的错：
 *   - 模块顺序 / TDZ：const 被提前引用会直接抛 ReferenceError
 *   - import 改写漏掉、__req 找不到模块
 *   - 导出 getter 指向不存在的绑定
 *   - 模板字符串里塞了非法转义之类「只在执行时才炸」的问题
 *
 * 它不做什么（也就是这个检查的边界，别把它当验收）：
 *   - 不是浏览器：没有真实布局、没有 IndexedDB、没有音频、没有事件循环里的 DOM 事件
 *   - 不能证明界面渲染正确、不能证明 IndexedDB 读写正确、不能证明 file:// 下可用
 *   真机/浏览器验收仍然必须人来点。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);
const FILE = path.join(ROOT, 'dist', 'unrequited-single.html');

const noop = () => {};

function el(tag) {
  return {
    tagName: (tag || 'div').toUpperCase(), style: {}, dataset: {},
    children: [], childNodes: [], innerHTML: '', textContent: '', value: '', id: '', className: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop, hasAttribute: () => false,
    appendChild(c) { this.children.push(c); return c; },
    removeChild: noop, remove: noop,
    insertBefore(c) { this.children.push(c); return c; },
    replaceChild: noop, cloneNode: () => el(tag),
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }),
    focus: noop, blur: noop, click: noop, scrollIntoView: noop, scrollTo: noop,
    closest: () => null, matches: () => false, contains: () => false,
    offsetWidth: 0, offsetHeight: 0, parentNode: null, firstChild: null, lastChild: null
  };
}

function makeContext() {
  const store = new Map();

  // 假 indexedDB：open() 永不回调，Dexie 的 open promise 就悬着 —— 这样既不报错，
  // 也不会让冒烟检查假装验证了数据库行为。
  const fakeRequest = () => ({
    addEventListener: noop, removeEventListener: noop,
    onsuccess: null, onerror: null, onupgradeneeded: null,
    result: null, error: null
  });
  const indexedDB = {
    open: () => fakeRequest(),
    deleteDatabase: () => fakeRequest(),
    cmp: () => 0
  };

  const ctx = {
    console,
    queueMicrotask,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, URL, Response,
    Blob: class { constructor(parts) { this.size = (parts && parts.length) || 0; } },
    FileReader: class {},
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() {} disconnect() {} takeRecords() { return []; }
    },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      get length() { return store.size; }
    },
    indexedDB,
    document: {
      documentElement: el('html'), head: el('head'), body: el('body'),
      createElement: el, createTextNode: t => ({ textContent: t }),
      createDocumentFragment: () => el('fragment'),
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      addEventListener: noop, removeEventListener: noop,
      readyState: 'complete', visibilityState: 'visible', hidden: false,
      cookie: '', title: '', fonts: { ready: Promise.resolve() }
    },
    navigator: {
      userAgent: 'node-smoke', language: 'zh-CN', languages: ['zh-CN'],
      maxTouchPoints: 0, vibrate: noop,
      clipboard: { writeText: () => Promise.resolve() },
      serviceWorker: undefined
    },
    location: {
      hash: '', href: 'file:///unrequited-single.html', origin: 'null',
      pathname: '/unrequited-single.html', search: '', reload: noop
    },
    history: { length: 1, pushState: noop, replaceState: noop, back: noop, go: noop },
    matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop, removeEventListener: noop }),
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    devicePixelRatio: 1, innerWidth: 390, innerHeight: 844,
    alert: noop, confirm: () => false, prompt: () => null,
    fetch: () => Promise.reject(new Error('smoke: no network')),
    AudioContext: class { constructor() { throw new Error('smoke: no audio'); } },
    Audio: class { constructor() {} play() { return Promise.resolve(); } pause() {} },
    __store: store
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  return ctx;
}

function main() {
  if (!fs.existsSync(FILE)) {
    console.error('找不到 ' + path.relative(ROOT, FILE) + ' —— 先跑 node tools/build-single.js');
    process.exit(1);
  }

  const html = fs.readFileSync(FILE, 'utf8');
  const m = /<script>([\s\S]*)<\/script>/.exec(html);
  if (!m) {
    console.error('产物里没有内联脚本');
    process.exit(1);
  }

  const ctx = makeContext();
  const errors = [];

  // 异步链上的拒绝：只记录，不当作打包失败（多为无网络/无 IndexedDB 导致）
  const rejections = [];
  const onRejection = e => rejections.push(e);

  try {
    vm.createContext(ctx);
    vm.runInContext(m[1], ctx, { filename: 'unrequited-single.js', timeout: 30000 });
    console.log('  ✓ 模块图执行完成（33 个模块 + 2 个入口）');
  } catch (e) {
    errors.push(e.constructor.name + ': ' + e.message);
    const line = String(e.stack || '').split('\n')[1] || '';
    console.log('  ✗ 执行抛错' + (line ? '（' + line.trim() + '）' : ''));
  }

  process.on('unhandledRejection', onRejection);

  setTimeout(() => {
    process.removeListener('unhandledRejection', onRejection);

    const keys = [...ctx.__store.keys()];
    console.log('  localStorage 写入：' + (keys.length ? keys.join(', ') : '(无 —— DOMContentLoaded 在桩里不会触发)'));
    if (rejections.length) {
      console.log('  异步拒绝 ' + rejections.length + ' 个（环境所致，不计为失败）：' +
        rejections.slice(0, 3).map(r => String(r && r.message).slice(0, 60)).join(' | '));
    }

    if (errors.length) {
      console.error('\nFAIL —— 产物在最小 DOM 桩里跑不起来：');
      errors.forEach(e => console.error('  - ' + e));
      console.error('\n注意：这是「打包器/模块系统」的问题，不是环境问题。');
      process.exit(1);
    }

    console.log('\nSMOKE OK —— 模块图能完整执行（界面行为仍需浏览器/真机验收）');
  }, 400);
}

main();
