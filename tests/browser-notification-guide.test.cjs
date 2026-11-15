const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../popup/popup.js'), 'utf8');
const helpers = source.slice(source.indexOf('function getNotificationBrowserInfo() {'), source.indexOf('// *** DisplayLimit 설정 초기화 함수 ***'));

function harness({ ua = 'Chrome/157.0', gecko = false, os = 'mac' } = {}) {
  const nodes = [];
  class Element {
    constructor(id = '') { this.id = id; this.children = []; this.style = {}; this.events = {}; nodes.push(this); }
    set textContent(text) { this.children = [String(text)]; }
    get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(name, listener) { this.events[name] = listener; }
    insertBefore(child) { child.parentNode = this; this.children.push(child); }
    remove() { const index = nodes.indexOf(this); if (index >= 0) nodes.splice(index, 1); }
  }
  const root = new Element('notification-check-wrapper');
  const text = new Element(); text.parentNode = root;
  const button = new Element('test-notification-btn');
  const link = new Element('settings-link');
  const opened = [];
  const ctx = vm.createContext({
    navigator: { userAgent: ua },
    document: {
      getElementById: id => nodes.find(node => node.id === id),
      querySelector: () => text,
      createElement: () => new Element(),
    },
    chrome: {
      runtime: {
        getManifest: () => gecko ? { browser_specific_settings: { gecko: { id: '@test' } } } : {},
        getPlatformInfo: callback => callback({ os }),
      },
      tabs: { create: options => opened.push(options) },
      notifications: { create() {} },
    },
  });
  vm.runInContext(helpers, ctx);
  return { ctx, nodes, button, link, opened, guide: () => nodes.find(node => node.id === 'os-notification-guide') };
}

for (const [ua, name, url] of [
  ['Firefox/161.0', 'Firefox', 'https://support.mozilla.org/kb/push-notifications-firefox'],
  ['Chrome/157.0 Edg/157.0', 'Microsoft Edge', 'edge://settings/content/notifications'],
  ['Chrome/157.0 Whale/4.0', 'Naver Whale', 'whale://settings/content/notifications'],
  ['Chrome/157.0', 'Google Chrome', 'chrome://settings/content/notifications'],
]) {
  test(`${name} notification guide and settings link use the matching browser`, () => {
    const h = harness({ ua });
    h.ctx.setupNotificationChecker();
    assert(h.guide().textContent.includes(`시스템 설정 > 알림 > ${name}`));
    h.link.events.click({ preventDefault() {} });
    assert.equal(h.opened[0].url, url);
    assert(h.link.textContent.includes(name));
  });
}

test('Firefox manifest identifies Firefox even when its user agent is overridden', () => {
  const h = harness({ gecko: true });
  h.ctx.showOSNotificationGuide();
  assert(h.guide().textContent.includes('Firefox'));
  assert(!h.guide().textContent.includes('Google Chrome'));
});

test('Windows guide uses the correct browser and repeated rendering does not duplicate it', () => {
  const h = harness({ ua: 'Firefox/161.0', os: 'win' });
  h.ctx.showOSNotificationGuide();
  h.ctx.showOSNotificationGuide();
  assert(h.guide().textContent.includes('Windows'));
  assert(h.guide().textContent.includes('Firefox'));
  assert.equal(h.nodes.filter(node => node.id === 'os-notification-guide').length, 1);
});
