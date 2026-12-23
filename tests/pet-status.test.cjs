const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
const start = source.indexOf('const PETS = {');
const end = source.indexOf('\nclass AssistantView', start);
const helper = source.slice(start, end);
function setup(storage = {}) {
  const pet = { dataset: { state: 'idle' }, contains: () => true };
  const bubble = { textContent: '', hidden: true };
  const image = { src: '', alt: '' };
  const still = { srcset: '' };
  const button = { title: '', attributes: {}, listeners: {}, setAttribute(k, v) { this.attributes[k] = v; }, addEventListener(k, v) { this.listeners[k] = v; } };
  const pickerButton = { title: '', attributes: {}, listeners: {}, setAttribute(k, v) { this.attributes[k] = v; }, addEventListener(k, v) { this.listeners[k] = v; } };
  const picker = { hidden: true, items: [], append(item) { this.items.push(item); } };
  Object.defineProperty(picker, 'innerHTML', { set() { this.items = []; } });
  const elements = { '#petCompanion': pet, '#petBubble': bubble, '#petImage': image, '#petStill': still, '#petButton': button, '#petPickerButton': pickerButton, '#petPicker': picker };
  let timer;
  const ctx = vm.createContext({
    $: selector => elements[selector],
    LS: { get(k) { return storage[k] ?? null; }, set(k, v) { storage[k] = v; } },
    h: (tag, attrs, ...children) => ({ tag, attrs, children }),
    document: { addEventListener() {} },
    clearTimeout() {},
    setTimeout(fn, delay) { timer = { fn, delay }; return 1; },
  });
  vm.runInContext(`${helper}\nglobalThis.updatePetStatusForTest = updatePetStatus; globalThis.setPetStateForTest = setPetState; globalThis.initPetForTest = initPet; globalThis.selectPetForTest = selectPet; globalThis.reactToPetForTest = reactToPet;`, ctx);
  return { ctx, pet, bubble, image, still, button, pickerButton, picker, storage, get timer() { return timer; } };
}
test('pet status follows assistant activity', () => {
  const t = setup();
  for (const [status, state, message] of [
    ['正在思考…', 'thinking', '我想一下…'],
    ['正在執行：browser…', 'tool', '我去找答案！'],
    ['等待你的核准…', 'approval', '等你點頭…'],
    ['連線中斷，正在重新連線…', 'reconnect', '我在找回連線…'],
    ['正在回覆…', 'reply', '來囉，正在回覆！'],
  ]) {
    t.ctx.updatePetStatusForTest(status);
    assert.equal(t.pet.dataset.state, state);
    assert.equal(t.bubble.textContent, message);
    assert.equal(t.bubble.hidden, false);
  }
});
test('pet selection persists and updates its image', () => {
  const t = setup();
  t.ctx.initPetForTest();
  assert.equal(t.image.src, '/assets/ditto-idle.gif');
  t.ctx.selectPetForTest('dog');
  assert.equal(t.storage['hc.pet'], 'dog');
  assert.equal(t.image.src, '/assets/puppy-idle.gif');
  assert.equal(t.still.srcset, '/assets/puppy-static.png');
  assert.equal(t.button.attributes['aria-label'], '和小汪互動');
  assert.equal(t.picker.hidden, true);
  assert.equal(t.picker.items.length, 3);
  assert.equal(t.picker.items[1].attrs['aria-pressed'], 'true');
  t.ctx.selectPetForTest('penguin');
  assert.equal(t.storage['hc.pet'], 'penguin');
  assert.equal(t.image.src, '/assets/penguin-idle.gif');
  assert.equal(t.still.srcset, '/assets/penguin-static.png');
  const next = setup(t.storage);
  next.ctx.initPetForTest();
  assert.equal(next.image.src, '/assets/penguin-idle.gif');
});
test('pet clicks trigger species-specific reactions and picker control', () => {
  const t = setup();
  t.ctx.initPetForTest();
  t.button.listeners.click();
  assert.equal(t.pet.dataset.state, 'play');
  assert.equal(t.bubble.textContent, '啵！軟綿綿～');
  t.ctx.selectPetForTest('dog');
  t.button.listeners.click();
  assert.equal(t.bubble.textContent, '汪！來玩吧！');
  t.ctx.selectPetForTest('penguin');
  t.button.listeners.click();
  assert.equal(t.bubble.textContent, '啾！你好呀！');
  t.pickerButton.listeners.click();
  assert.equal(t.picker.hidden, false);
  assert.equal(t.pickerButton.attributes['aria-expanded'], 'true');
});
test('timed pet messages return to idle', () => {
  const t = setup();
  t.ctx.setPetStateForTest('celebrate', '答覆完成！', 2600);
  assert.equal(t.pet.dataset.state, 'celebrate');
  assert.equal(t.bubble.hidden, false);
  assert.equal(t.timer.delay, 2600);
  t.timer.fn();
  assert.equal(t.pet.dataset.state, 'idle');
  assert.equal(t.bubble.textContent, '');
  assert.equal(t.bubble.hidden, true);
});
