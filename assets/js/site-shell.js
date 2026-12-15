// Shared site navigation. The static Home link survives a slow or failed script.
(() => {
  const root = new URL('../../', document.currentScript.src);
  const pages = [['Projects', 'projects/'], ['Parables', 'parables/'], ['Blog', 'blog/'], ['Contact', 'contact/']];
  document.querySelectorAll('[data-site-nav]').forEach((list) => {
    for (const [label, path] of pages) {
      const li = document.createElement('li');
      const link = document.createElement('a');
      li.className = 'nav-item';
      link.className = 'nav-link text-dark';
      link.href = new URL(path, root).href;
      link.textContent = label;
      if (list.dataset.siteNav === path.split('/')[0]) link.setAttribute('aria-current', 'location');
      li.append(link);
      list.append(li);
    }
    // Do not swap the fallback link for a button that cannot open the menu.
    if (typeof window.jQuery?.fn?.collapse === 'function') {
      list.closest('[data-site-header]').classList.add('site-nav-ready');
    }
  });
})();
