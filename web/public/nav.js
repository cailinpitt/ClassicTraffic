// Shared top bar with a menu. Injected on every page except TV mode.
(function () {
  var links = [
    ['./', 'Home'],
    ['map.html', 'Map'],
    ['guess.html', 'Daily guess'],
    ['stats.html', 'Stats'],
    ['state.html', 'By state'],
    ['status.html', 'Status'],
    ['tv.html', 'TV mode'],
    ['wrapped.html', '2026 Wrapped'],
    ['https://bsky.app/starter-pack/did:plc:tywcq5ggl4bggjgisgrvhlkr/3mjggqgewhm25', 'Follow the bots'],
    ['https://github.com/CailinPitt/ClassicTraffic', 'Source code'],
  ];
  var here = location.pathname.split('/').pop() || '';
  var bar = document.createElement('div');
  bar.className = 'topbar';
  var nav = document.createElement('nav');
  nav.id = 'site-menu';
  nav.setAttribute('aria-label', 'Site');
  links.forEach(function (l) {
    var a = document.createElement('a');
    a.href = l[0];
    a.textContent = l[1];
    var file = l[0] === './' ? '' : l[0];
    if (file === here || (file === '' && (here === '' || here === 'index.html'))) a.setAttribute('aria-current', 'page');
    nav.appendChild(a);
  });
  var brand = document.createElement('a');
  brand.className = 'topbar-brand';
  brand.href = './';
  brand.textContent = 'Classic Traffic';
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'topbar-toggle';
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', 'site-menu');
  btn.setAttribute('aria-label', 'Site menu');
  btn.innerHTML = '<span aria-hidden="true">☰</span> Menu';
  function set(open) {
    bar.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  btn.addEventListener('click', function () { set(!bar.classList.contains('open')); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && bar.classList.contains('open')) { set(false); btn.focus(); }
  });
  document.addEventListener('click', function (e) {
    if (!bar.contains(e.target)) set(false);
  });
  bar.appendChild(brand);
  bar.appendChild(btn);
  bar.appendChild(nav);
  document.body.insertBefore(bar, document.body.firstChild);

  // "Skip to content": first tab stop on every page, shown on focus
  var main = document.querySelector('main');
  if (main) {
    if (!main.id) main.id = 'main';
    main.setAttribute('tabindex', '-1');
    var skip = document.createElement('a');
    skip.className = 'skip-link';
    skip.href = '#' + main.id;
    skip.textContent = 'Skip to content';
    // The index page routes on the address hash, so move focus instead of navigating
    skip.addEventListener('click', function (e) {
      e.preventDefault();
      main.focus();
      main.scrollIntoView();
    });
    document.body.insertBefore(skip, document.body.firstChild);
  }
})();
