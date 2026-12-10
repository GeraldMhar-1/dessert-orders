// Shared page script: loads the account, builds the nav bar for the role,
// and sends anyone who must change their password to the account page.
window.mePromise = (async () => {
  const res = await fetch('/api/me');
  if (res.status === 401) {
    location.href = '/login.html';
    return null;
  }
  if (!res.ok) {
    location.href = '/login.html';
    return null;
  }
  const user = await res.json();
  window.currentUser = user;

  if (user.must_change_password && !location.pathname.endsWith('/account.html')) {
    location.href = '/account.html';
    return user;
  }

  const bar = document.getElementById('auth-bar');
  if (bar) {
    const links = [['/', 'Menu']];
    if (user.role === 'customer') {
      links.push(['/cart.html', 'Cart'], ['/my-orders.html', 'My orders']);
    } else {
      links.push(
        ['/orders.html', 'Orders'],
        ['/ingredients.html', 'Ingredients'],
        ['/recipes.html', 'Recipes']
      );
    }
    if (user.role === 'admin') {
      links.push(
        ['/menu-admin.html', 'Menu admin'],
        ['/staff.html', 'Staff'],
        ['/discounts.html', 'Promo codes']
      );
    }
    links.push(['/account.html', 'Account']);

    bar.textContent = '';
    links.forEach(([href, text]) => {
      const a = document.createElement('a');
      a.href = href;
      a.textContent = text;
      bar.append(a, ' · ');
    });

    const who = document.createElement('span');
    who.textContent = user.username + ' (' + user.role + ') ';
    bar.append(who);

    const out = document.createElement('button');
    out.type = 'button';
    out.textContent = 'Log out';
    out.addEventListener('click', async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.href = '/login.html';
    });
    bar.append(out);
  }

  return user;
})();

// Cart shared by the menu page and the cart page.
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
};

window.money = (value) => '₱' + Number(value || 0).toFixed(2);
