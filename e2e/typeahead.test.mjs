// Behavior tests for the sign-in typeahead script, without a browser or network.
// Run with `npm run test:unit` in this directory.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/typeahead.js', import.meta.url), 'utf8');

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.hidden = false;
    this.className = '';
    this.textContent = '';
  }

  set id(value) {
    this.setAttribute('id', value);
  }

  get id() {
    return this.attributes.get('id') ?? '';
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  contains(node) {
    for (let current = node; current; current = current.parent) {
      if (current === this) return true;
    }
    return false;
  }

  closest(selector) {
    for (let current = this; current; current = current.parent) {
      if (selector === '.picker' && current.className.split(/\s+/).includes('picker')) {
        return current;
      }
    }
    return null;
  }

  scrollIntoView() {}
}

class FakeInput extends FakeElement {
  constructor() {
    super('input');
    this.value = '';
  }

  focus() {}
}

class FakeImage extends FakeElement {
  addEventListener(type, listener) {
    super.addEventListener(type, listener);
  }

  set src(value) {
    this.setAttribute('src', value);
  }
}

function setup({ response } = {}) {
  const picker = new FakeElement('div');
  picker.className = 'picker';
  const input = new FakeInput();
  const list = new FakeElement('ul');
  list.hidden = true;
  const status = new FakeElement('p');
  status.hidden = true;
  picker.append(input, list, status);
  const outside = new FakeElement('label');

  const documentListeners = new Map();
  const document = {
    getElementById(id) {
      if (id === 'handle') return input;
      if (id === 'handle-suggestions') return list;
      if (id === 'handle-status') return status;
      return null;
    },
    createElement(tag) {
      return new FakeElement(tag);
    },
    addEventListener(type, listener) {
      const listeners = documentListeners.get(type) ?? [];
      listeners.push(listener);
      documentListeners.set(type, listeners);
    },
  };

  let now = 0;
  let timers = [];
  let nextTimer = 1;
  const setTimeout = (fn, ms) => {
    const id = nextTimer++;
    timers.push({ id, at: now + ms, fn });
    return id;
  };
  const clearTimeout = (id) => {
    timers = timers.filter((timer) => timer.id !== id);
  };
  const flushTimers = () => {
    const due = timers;
    timers = [];
    for (const timer of due) timer.fn();
  };

  const calls = [];
  const fetch = (url, options = {}) => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const call = { url: String(url), signal: options.signal, resolve, reject, aborted: false };
    calls.push(call);
    options.signal?.addEventListener?.('abort', () => {
      call.aborted = true;
      reject(new Error('aborted'));
    });
    return promise;
  };

  const context = vm.createContext({
    document,
    HTMLInputElement: FakeInput,
    Image: FakeImage,
    URL,
    AbortController,
    fetch,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, context, { filename: 'typeahead.js' });

  const dispatch = (target, listeners, event) => {
    for (const listener of listeners ?? []) listener(event);
  };
  const type = (value) => {
    input.value = value;
    dispatch(input, input.listeners.get('input'), { target: input });
  };
  const key = (name) => {
    const event = {
      key: name,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    dispatch(input, input.listeners.get('keydown'), event);
    return event;
  };
  const pointerdownOutside = () => {
    dispatch(null, documentListeners.get('pointerdown'), { target: outside });
  };
  const pointerupOutside = () => {
    dispatch(null, documentListeners.get('pointerup'), { target: outside });
  };
  const clickOutside = () => {
    dispatch(null, documentListeners.get('click'), { target: outside });
  };
  const focusOutside = () => {
    dispatch(null, documentListeners.get('focusin'), { target: outside });
  };
  const respond = async (call) => {
    const actors = response ?? [{ did: 'did:plc:a', handle: 'alice.example', displayName: 'Alice' }];
    call.resolve({
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({ actors }),
    });
    await new Promise((resolve) => setImmediate(resolve));
  };

  return {
    input,
    list,
    status,
    calls,
    flushTimers,
    type,
    key,
    pointerdownOutside,
    pointerupOutside,
    clickOutside,
    focusOutside,
    respond,
  };
}

async function flushMicrotasks() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

for (const [name, dismiss] of [
  ['Escape', (ui) => ui.key('Escape')],
  ['Tab', (ui) => ui.key('Tab')],
  [
    'outside click',
    (ui) => {
      ui.pointerdownOutside();
      ui.focusOutside();
      ui.pointerupOutside();
      ui.clickOutside();
    },
  ],
  ['outside focus', (ui) => ui.focusOutside()],
]) {
  for (const phase of ['debounce', 'in-flight fetch']) {
    test(`${name} during ${phase} cancels suggestions`, async () => {
      const ui = setup();
      ui.type('alice');
      if (phase === 'in-flight fetch') {
        ui.flushTimers();
        assert.equal(ui.calls.length, 1);
      }
      dismiss(ui);
      if (phase === 'debounce') ui.flushTimers();

      if (phase === 'in-flight fetch') await ui.respond(ui.calls[0]);
      await flushMicrotasks();

      assert.equal(ui.list.hidden, true);
      assert.equal(ui.list.children.length, 0);
      assert.equal(ui.input.getAttribute('aria-expanded'), 'false');
      assert.equal(ui.status.hidden, true);
    });
  }
}

for (const phase of ['debounce', 'in-flight fetch']) {
  test(`outside pointerdown alone cancels suggestions during ${phase}`, async () => {
    const ui = setup();
    ui.type('alice');
    if (phase === 'in-flight fetch') {
      ui.flushTimers();
      assert.equal(ui.calls.length, 1);
    }
    ui.pointerdownOutside();
    if (phase === 'debounce') ui.flushTimers();
    if (phase === 'in-flight fetch') await ui.respond(ui.calls[0]);
    await flushMicrotasks();

    assert.equal(ui.list.hidden, true);
    assert.equal(ui.list.children.length, 0);
    assert.equal(ui.input.getAttribute('aria-expanded'), 'false');
  });
}

test('outside press keeps the list in place until the click finishes', async () => {
  const ui = setup();
  ui.type('alice');
  ui.flushTimers();
  await ui.respond(ui.calls[0]);
  assert.equal(ui.list.hidden, false);

  ui.pointerdownOutside();
  ui.focusOutside();
  assert.equal(ui.list.hidden, false, 'list must not collapse before the click');

  ui.pointerupOutside();
  ui.clickOutside();
  assert.equal(ui.list.hidden, true);
});

test('suggestions render and keyboard selection fills the handle', async () => {
  const ui = setup({
    response: [
      { did: 'did:plc:a', handle: 'alice.example', displayName: 'Alice' },
      { did: 'did:plc:b', handle: 'alice2.example', displayName: 'Alice Two' },
    ],
  });
  ui.type('alice');
  ui.flushTimers();
  await ui.respond(ui.calls[0]);

  assert.equal(ui.list.hidden, false);
  assert.equal(ui.list.children.length, 2);
  assert.equal(ui.input.getAttribute('aria-expanded'), 'true');
  ui.key('ArrowDown');
  assert.equal(ui.list.children[0].getAttribute('aria-selected'), 'true');
  const enter = ui.key('Enter');
  assert.equal(enter.defaultPrevented, true);
  assert.equal(ui.input.value, 'alice.example');
  assert.equal(ui.list.hidden, true);
});
