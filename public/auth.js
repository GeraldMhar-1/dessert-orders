(async () => {
  const res = await fetch('/api/me');
  if (res.status === 401) {
    location.href = '/login.html';
    return;
  }
  const user = await res.json();

  if (user.must_change_password && location.pathname !== '/account.html') {
  location.href = '/account.html';
  return;
  }

  const bar = document.getElementById('auth-bar');
  if (bar) {
    bar.textContent = 'Logged in as ' + user.username + ' (' + user.role + ') ';
    const btn = document.createElement('button');
    const link = document.createElement('a');
    link.href = '/account.html';
    link.textContent = 'Change password';
    bar.append(link, ' ');
    btn.textContent = 'Log out';
    btn.addEventListener('click', async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.href = '/login.html';
    });
    bar.appendChild(btn);
  }

  if (user.role !== 'admin') {
    document.querySelectorAll('.admin-only').forEach(el => { el.hidden = true; });
  }

  if (user.role === 'customer') {
  document.querySelectorAll('.staff-only').forEach(el => { el.hidden = true; });
  }

  if (user.role !== 'customer') {
  document.querySelectorAll('.customer-only').forEach(el => { el.hidden = true; });
}
})();