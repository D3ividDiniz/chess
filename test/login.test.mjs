import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile('public/js/login.js', 'utf8');

function setup(hasClient = true, signOutError = null) {
  const elements = Object.fromEntries(['login-page', 'login-google', 'login-guest', 'account-button', 'login-error', 'account-error'].map(id => [id, {
    hidden: false, disabled: false, textContent: '', dataset: {},
    addEventListener(_type, listener) { this.click = listener; },
  }]));
  const calls = [];
  const stored = new Map();
  let callback;
  const client = { auth: {
    onAuthStateChange(listener) { callback = listener; },
    async signInWithOAuth(options) { calls.push(options); return { error: null }; },
    async signOut(options) { calls.push(options); return { error: signOutError }; },
  } };
  const theme = { content: '' };
  let loginVisible = true;
  const context = {
    document: { body: {}, documentElement: { classList: { toggle: (_name, visible) => { loginVisible = visible; } } }, querySelector: selector => selector.startsWith('meta') ? theme : elements[selector.slice(1)], dispatchEvent() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#1b1d22' }),
    setTimeout: fn => fn(),
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    window: { location: { origin: 'https://www.dabliuchess.space', hash: '' }, ...(hasClient ? { supabase: { createClient: () => client } } : {}) },
    sessionStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    URLSearchParams,
  };
  vm.runInNewContext(source, context);
  return { elements, calls, theme, session: value => callback('INITIAL_SESSION', value) };
}

test('guest can continue and reopen Google login', async () => {
  const { elements, calls, theme, session } = setup();
  session(null);
  assert.equal(theme.content, '#1b1d22');
  assert.equal(elements['login-page'].hidden, false);
  elements['login-guest'].click();
  assert.equal(elements['login-page'].hidden, true);
  assert.equal(theme.content, '#1b1d22');
  await elements['account-button'].click();
  assert.equal(elements['login-page'].hidden, false);
  assert.equal(theme.content, '#1b1d22');
  await elements['login-google'].click();
  assert.equal(calls[0].provider, 'google');
  assert.equal(calls[0].options.redirectTo, 'https://www.dabliuchess.space/');
});

test('a signed-in session closes the login and signs out locally', async () => {
  const { elements, calls, session } = setup();
  session({ user: { id: 'user' } });
  assert.equal(elements['login-page'].hidden, true);
  assert.equal(elements['account-button'].textContent, 'Sair da conta');
  await elements['account-button'].click();
  assert.equal(calls[0].scope, 'local');
  assert.equal(elements['login-page'].hidden, false);
});

test('login failure leaves guest access available', async () => {
  const { elements } = setup(false);
  assert.match(elements['login-error'].textContent, /Não foi possível/);
  elements['login-guest'].click();
  assert.equal(elements['login-page'].hidden, true);
});


test('logout failure keeps the account visible and reports the problem', async () => {
  const { elements, session } = setup(true, new Error('Network failure'));
  session({ user: { id: 'user' } });
  await elements['account-button'].click();
  assert.equal(elements['login-page'].hidden, true);
  assert.equal(elements['account-error'].hidden, false);
  assert.match(elements['account-error'].textContent, /Não foi possível sair/);
});
