/* Applies the saved or system theme before the page paints. */
(function () {
  var t = null;
  try { t = localStorage.getItem('atsr-theme'); } catch (e) {}
  if (!t) t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
})();
