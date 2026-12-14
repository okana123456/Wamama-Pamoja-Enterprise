/* Installation only: no business data or authentication tokens are stored here. */
(() => {
  let pendingPrompt = null;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pendingPrompt = event;
  });
  window.addEventListener('appinstalled', () => { pendingPrompt = null; });

  function instructions() {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'install-app-title');
    dialog.style.cssText = 'max-width:420px;width:calc(100% - 48px);box-sizing:border-box;border:1px solid var(--border);border-radius:var(--radius-lg);padding:24px;background:var(--surface);color:var(--text)';
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    dialog.innerHTML = `<h2 id="install-app-title">Install Wamama Pamoja</h2><p>${standalone() ? 'You are already using the installed app.' : ios ? 'In Safari, tap Share, then Add to Home Screen, and tap Add.' : 'Open your browser menu and choose Install app or Add to Home screen. On a computer, look for the install icon beside the address bar. If installation is unavailable, bookmark this page in Chrome, Edge or Safari.'}</p><p>Install from the website address you want the shortcut to open. An internet connection is required. Reopening the app checks for the latest page; an already open app does not update instantly.</p><form method="dialog"><button class="btn btn-primary" type="submit">Close</button></form>`;
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
  }
  window.WamamaInstall = {
    async open() {
      if (!pendingPrompt || standalone()) return instructions();
      const prompt = pendingPrompt;
      pendingPrompt = null;
      try { await prompt.prompt(); await prompt.userChoice; }
      catch { instructions(); }
    }
  };
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(registration => registration.update())
      .catch(error => console.warn('App installation is unavailable:', error.message));
  }
})();
