(() => {
  const pages = {
    menu: { element: document.getElementById('menu-page'), title: 'Banyan Table · Sample menu' },
    reservation: { element: document.getElementById('reservation-page'), title: 'Banyan Table · Sample reservation' },
  };
  let index = 0;
  let lastIndex = 0;
  let page = location.hash === '#reservation' ? 'reservation' : 'menu';

  function report() {
    window.parent.postMessage({ type: 'rumazi.preview.restaurant.navigation', page, canGoBack: index > 0, canGoForward: index < lastIndex }, location.origin);
  }
  function render() {
    for (const [key, value] of Object.entries(pages)) value.element.hidden = key !== page;
    document.title = pages[page].title;
    report();
  }
  function go(next) {
    if (!pages[next] || page === next) return;
    page = next;
    index += 1;
    lastIndex = index;
    history.pushState({ rumaziPreview: true, index, page }, '', `#${page}`);
    render();
    window.scrollTo(0, 0);
  }

  history.replaceState({ rumaziPreview: true, index, page }, '', `#${page}`);
  document.querySelectorAll('[data-page]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault();
    go(link.dataset.page);
  }));
  window.addEventListener('popstate', event => {
    if (!event.state?.rumaziPreview || !pages[event.state.page]) return;
    index = event.state.index;
    page = event.state.page;
    render();
    window.scrollTo(0, 0);
  });
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'rumazi.preview.restaurant.command') return;
    if (event.data.action === 'back' && index > 0) history.back();
    if (event.data.action === 'forward' && index < lastIndex) history.forward();
    if (event.data.action === 'reload') location.reload();
  });
  document.getElementById('reservation-form').addEventListener('submit', event => {
    event.preventDefault();
    const status = document.getElementById('reservation-status');
    status.textContent = 'Your sample note stays on this page. No reservation was sent.';
    status.hidden = false;
  });
  render();
})();
