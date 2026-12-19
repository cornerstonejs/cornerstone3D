// The startup reporter of the test pages. A page that fails while it loads,
// before its own reporter starts (window.mobileSmoke), sends nothing, and the
// runner would wait for its timeout. This script sends the first such error
// at once instead: a script that does not load, an exception while the
// modules run, or a rejected promise. The build puts it inline in every page,
// before any module of the page runs, with the version of the page's report.
(() => {
  const version = document.currentScript.dataset.version;
  let reported = false;
  // The message goes into the run's summary: no address query, no capture
  // token, and a bounded length.
  const clean = (text) =>
    String(text)
      .replace(/(\w+:\/\/[^\s?#]*)[?#]\S*/g, '$1')
      .replace(/[0-9a-f]{32}/g, '<token>')
      .slice(0, 260);
  const report = (message) => {
    // Once the page's own reporter starts, it reports every error itself.
    if (reported || window.mobileSmoke) return;
    reported = true;
    const token = new URLSearchParams(location.search).get('capture');
    if (!/^[0-9a-f]{32}$/.test(token ?? '')) return;
    const prefix = '/capture/' + token + '/';
    const body = JSON.stringify({
      version,
      stage: 'load',
      done: true,
      shots: {},
      errors: [clean(message)],
    });
    fetch(prefix + 'report', { method: 'POST', body })
      .then(
        (result) =>
          result.ok && fetch(prefix + 'done', { method: 'POST', body: '' })
      )
      .catch(() => {});
  };
  addEventListener(
    'error',
    (event) => {
      const { target } = event;
      if (target instanceof HTMLScriptElement)
        report('A script did not load: ' + target.src);
      // An image or a style sheet that did not load does not stop the page.
      else if (event instanceof ErrorEvent)
        report(
          (event.message || event.error) +
            (event.filename
              ? ' at ' + event.filename + ':' + event.lineno + ':' + event.colno
              : '')
        );
    },
    true
  );
  addEventListener('unhandledrejection', (event) =>
    report('Unhandled rejection: ' + (event.reason?.message ?? event.reason))
  );
})();
