// Shared page script: builds the header for the role, and gives every page
// the same message, busy and confirm helpers.
//
// Every page includes this straight after <header id="auth-bar"></header>.

// ---------------------------------------------------------------------
// Cart shared by the menu page and the cart page
// ---------------------------------------------------------------------
window.readCart = () => {
  try {
    const cart = JSON.parse(localStorage.getItem('dessertCart') || '[]');
    return Array.isArray(cart) ? cart : [];
  } catch {
    return [];
  }
};
window.writeCart = (cart) => {
  localStorage.setItem('dessertCart', JSON.stringify(cart));
  // The header count is part of the cart, so it changes with it.
  if (typeof window.refreshCartCount === 'function') window.refreshCartCount();
};

// Run a function again when the person comes back to this tab. A page that
// was left open must not show an old list.
window.onPageShown = (fn) => {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) fn();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) fn();
  });
};

window.money = (value) => {
  const n = Number(value || 0);
  const fixed = Math.abs(n).toFixed(2);
  const dot = fixed.indexOf('.');
  const whole = fixed.slice(0, dot).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '-₱' : '₱') + whole + fixed.slice(dot);
};

// A status word with its own colour. The word is always there, so the
// colour is never the only signal.
window.statusBadge = (status) => {
  const word = String(status || '');
  const span = document.createElement('span');
  span.className = 'badge badge-' + (word || 'draft');
  span.textContent = word ? word.charAt(0).toUpperCase() + word.slice(1) : 'Unknown';
  return span;
};

// ---------------------------------------------------------------------
// One message area per page: info, success or error
// ---------------------------------------------------------------------
window.showMessage = (text, kind) => {
  const box = document.getElementById('message') ||
    document.getElementById('customer-message');
  if (!box) return;

  const k = kind === 'success' || kind === 'error' ? kind : 'info';
  const words = text === undefined || text === null ? '' : String(text);

  box.className = words ? 'message message-' + k : 'message';
  box.textContent = words;

  if (!words) {
    box.removeAttribute('role');
    box.removeAttribute('aria-live');
    box.removeAttribute('tabindex');
    return;
  }

  // A screen reader announces both; an error also takes the focus, so a
  // keyboard user lands on the words that explain what went wrong.
  box.setAttribute('role', k === 'error' ? 'alert' : 'status');
  box.setAttribute('aria-live', k === 'error' ? 'assertive' : 'polite');
  if (k === 'error') {
    box.tabIndex = -1;
    box.focus();
  } else {
    box.removeAttribute('tabindex');
  }
};

// The same two states in a list place, where the list itself failed.
window.showLoading = (container) => {
  if (!container) return;
  container.textContent = '';
  const p = document.createElement('p');
  p.className = 'loading';
  p.textContent = 'Loading…';
  container.appendChild(p);
};

window.showLoadError = (container) => {
  if (!container) return;
  container.textContent = '';
  const p = document.createElement('p');
  p.className = 'message message-error';
  p.textContent = 'Could not load this page. Check that the server is running.';
  container.appendChild(p);
};

// One button, one request: disable it and say what is happening. The button
// comes back whether the request worked or not.
window.withBusy = async (button, word, fn) => {
  if (!button) return fn();
  const oldText = button.textContent;
  const wasDisabled = button.disabled;
  button.disabled = true;
  button.textContent = word;
  try {
    return await fn();
  } finally {
    button.textContent = oldText;
    button.disabled = wasDisabled;
  }
};

// ---------------------------------------------------------------------
// A confirm that explains itself. Returns true or false.
// ---------------------------------------------------------------------
window.confirmAction = ({ title, body, ok, danger } = {}) => new Promise((resolve) => {
  const opener = document.activeElement;
  let done = false;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';

  const panel = document.createElement('div');
  panel.className = 'modal';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');

  const heading = document.createElement('h2');
  heading.id = 'confirm-title';
  heading.textContent = title || 'Are you sure?';
  panel.setAttribute('aria-labelledby', heading.id);

  const text = document.createElement('p');
  text.textContent = body || '';

  const actions = document.createElement('div');
  actions.className = 'modal-actions';

  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = danger ? 'btn-danger' : '';
  yes.textContent = ok || 'Yes';

  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'btn-quiet';
  no.textContent = 'Cancel';

  actions.append(yes, no);
  panel.append(heading, text, actions);
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);

  const buttons = [yes, no];

  function close(answer) {
    if (done) return;
    done = true;
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
    resolve(answer);
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(false);
      return;
    }
    if (event.key !== 'Tab') return;
    // Keep the focus inside the panel while it is open.
    const at = buttons.indexOf(document.activeElement);
    event.preventDefault();
    const step = event.shiftKey ? -1 : 1;
    const next = at < 0
      ? buttons[0]
      : buttons[(at + step + buttons.length) % buttons.length];
    next.focus();
  }

  yes.addEventListener('click', () => close(true));
  no.addEventListener('click', () => close(false));
  // A click outside the panel does nothing. The panel is the only live part.
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) e.preventDefault();
  });
  document.addEventListener('keydown', onKey, true);
  yes.focus();
});

// ---------------------------------------------------------------------
// The account, the header and the role nav
// ---------------------------------------------------------------------
const HEADER_LINKS = {
  customer: [
    ['/cart.html', 'Cart'],
    ['/my-orders.html', 'My orders']
  ],
  staff: [
    ['/orders.html', 'Orders'],
    ['/ingredients.html', 'Ingredients'],
    ['/recipes.html', 'Recipes'],
    ['/suppliers.html', 'Suppliers'],
    ['/purchases.html', 'Purchases']
  ],
  admin: [
    ['/orders.html', 'Orders'],
    ['/ingredients.html', 'Ingredients'],
    ['/recipes.html', 'Recipes'],
    ['/suppliers.html', 'Suppliers'],
    ['/purchases.html', 'Purchases'],
    ['/menu-admin.html', 'Menu admin'],
    ['/staff.html', 'Staff'],
    ['/discounts.html', 'Promo codes']
  ]
};

// "/" and "/index.html" are the same page, and a trailing slash never counts.
function here() {
  let path = location.pathname.replace(/\/+$/, '');
  if (path === '' || path === '/index.html') path = '/';
  return path;
}

function buildHeader(user) {
  const bar = document.getElementById('auth-bar');
  if (!bar) return;

  const current = here();
  bar.textContent = '';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = '/';
  brand.textContent = 'Dessert Orders';
  bar.appendChild(brand);

  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', 'Main');

  const links = [['/', 'Menu']].concat(HEADER_LINKS[user.role] || [])
    .concat([['/account.html', 'Account']]);

  links.forEach(([href, text]) => {
    const a = document.createElement('a');
    a.href = href;
    let label = text;
    if (user.role === 'customer' && href === '/cart.html') {
      const lines = window.readCart().length;
      label = 'Cart (' + lines + ')';
    }
    a.textContent = label;
    if (href === current) a.setAttribute('aria-current', 'page');
    nav.appendChild(a);
  });
  bar.appendChild(nav);

  const who = document.createElement('div');
  who.className = 'who';

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = user.username + ' (' + user.role + ')';
  who.appendChild(name);

  const out = document.createElement('button');
  out.type = 'button';
  out.className = 'btn-quiet';
  out.textContent = 'Log out';
  out.addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login.html';
  });
  who.appendChild(out);
  bar.appendChild(who);

  // Redraw the cart count in place when the cart changes.
  window.refreshCartCount = () => {
    const link = nav.querySelector('a[href="/cart.html"]');
    if (!link) return;
    link.textContent = 'Cart (' + window.readCart().length + ')';
  };
}

window.mePromise = (async () => {
  const res = await fetch('/api/me');
  if (res.status === 401 || !res.ok) {
    location.href = '/login.html';
    return null;
  }
  const user = await res.json();
  window.currentUser = user;

  if (user.must_change_password && !location.pathname.endsWith('/account.html')) {
    location.href = '/account.html';
    return user;
  }

  buildHeader(user);
  return user;
})();
