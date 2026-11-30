const loginPage = document.querySelector('#login-page');
const loginButton = document.querySelector('#login-google');
const guestButton = document.querySelector('#login-guest');
const accountButton = document.querySelector('#account-button');
const loginError = document.querySelector('#login-error');
const guestKey = 'dabliu-chess-guest';

const client = window.supabase?.createClient(
  'https://elnrmnseyvqqexpnkdws.supabase.co',
  'sb_publishable_EwRNGBlnqZ1cv5uFLs7uEw_rawj1XKP',
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } },
);

function guestSession() {
  try { return sessionStorage.getItem(guestKey) === '1'; }
  catch { return false; }
}

function setGuestSession(enabled) {
  try {
    if (enabled) sessionStorage.setItem(guestKey, '1');
    else sessionStorage.removeItem(guestKey);
  } catch { /* The guest session lasts until the page is reloaded. */ }
}

function showError(message) {
  loginError.textContent = message;
  loginError.hidden = !message;
}

function renderSession(user) {
  loginPage.hidden = Boolean(user) || guestSession();
  document.querySelector('meta[name="theme-color"]').content = loginPage.hidden ? getComputedStyle(document.body).getPropertyValue('--bg').trim() : '#f5f6f3';
  accountButton.textContent = user ? 'Sair da conta' : 'Entrar na conta';
  accountButton.dataset.signedIn = user ? 'true' : 'false';
}

guestButton.addEventListener('click', () => {
  setGuestSession(true);
  loginPage.hidden = true;
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
});

loginButton.addEventListener('click', async () => {
  if (!client) {
    showError('Não foi possível carregar o login. Tente novamente mais tarde.');
    return;
  }
  showError('');
  loginButton.disabled = true;
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/`, queryParams: { prompt: 'select_account' } },
    });
    if (error) throw error;
  } catch {
    showError('Não foi possível iniciar o login. Tente novamente.');
    loginButton.disabled = false;
  }
});

accountButton.addEventListener('click', async () => {
  if (accountButton.dataset.signedIn !== 'true') {
    setGuestSession(false);
    showError('');
    loginPage.hidden = false;
    document.querySelector('meta[name="theme-color"]').content = '#f5f6f3';
    return;
  }
  accountButton.disabled = true;
  try {
    const { error } = await client.auth.signOut({ scope: 'local' });
    if (error) throw error;
    setGuestSession(false);
    renderSession(null);
  } catch {
    loginPage.hidden = false;
    showError('Não foi possível sair da conta. Tente novamente.');
  } finally {
    accountButton.disabled = false;
  }
});

if (new URLSearchParams(window.location.hash.slice(1)).has('error')) {
  showError('Não foi possível entrar com o Google. Tente novamente.');
}

if (client) {
  client.auth.onAuthStateChange((_event, session) => {
    if (session?.user) setGuestSession(false);
    renderSession(session?.user || null);
    setTimeout(() => document.dispatchEvent(new CustomEvent('dabliu:session', { detail: { client, user: session?.user || null } })), 0);
  });
} else {
  showError('Não foi possível carregar o login. Tente novamente mais tarde.');
  renderSession(null);
}
