/* Cookie choice for shipbay3pl.com.
   The Google tag (Google Ads, container GTM-TDTQSNT9) loads only after a visitor presses Accept.
   No choice yet, "Decline", or a browser that sends Global Privacy Control = it never loads.
   Any element with data-cookie-settings reopens the box. */
(function () {
  var KEY = 'shipbay-consent', TAG = 'GTM-TDTQSNT9', box = null, loaded = false;
  var gpc = navigator.globalPrivacyControl === true;
  function read() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function write(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }

  function loadTag() {
    if (loaded) return; loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    var s = document.createElement('script');
    s.async = true; s.src = 'https://www.googletagmanager.com/gtm.js?id=' + TAG;
    document.head.appendChild(s);
  }

  function choose(v) {
    var was = read(); write(v); box.hidden = true;
    if (v === 'accepted') loadTag();
    else if (was === 'accepted' || loaded) location.reload(); // drop a tag that is already running
  }

  function build() {
    var css = document.createElement('style');
    css.textContent =
      '.sbc{position:fixed;left:18px;bottom:18px;z-index:220;max-width:380px;background:#fff;color:#101C2B;border:1px solid #E6E8EC;border-radius:16px;padding:20px 22px;box-shadow:0 18px 50px rgba(16,28,43,.16);font-family:Archivo,system-ui,sans-serif;text-align:left}' +
      '.sbc[hidden]{display:none}.sbc b{display:block;font-size:15px;margin-bottom:6px}.sbc p{font-size:13px;line-height:1.55;color:#5A6473;margin:0 0 14px}' +
      '.sbc a{color:#BF4700;text-decoration:underline}.sbc div{display:flex;gap:9px}' +
      '.sbc button{flex:1;padding:11px;border-radius:9px;border:1.5px solid #101C2B;background:#fff;color:#101C2B;font:700 13.5px Archivo,system-ui,sans-serif;cursor:pointer}' +
      '.sbc button:focus-visible,.sbc a:focus-visible{outline:3px solid #BF4700;outline-offset:2px}' +
      '@media(max-width:460px){.sbc{left:12px;right:12px;bottom:12px;max-width:none}}';
    document.head.appendChild(css);
    box = document.createElement('div');
    box.className = 'sbc'; box.hidden = true;
    box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Cookie choice');
    box.innerHTML = '<b>Cookies on shipbay</b><p>We would like to use Google Ads cookies to see which ads bring people here. The site works the same either way. Details in our <a href="privacy.html#cookies">Privacy Policy</a>.</p>' +
      '<div><button type="button" data-v="declined">Decline</button><button type="button" data-v="accepted">Accept</button></div>';
    box.addEventListener('click', function (e) { var v = e.target.getAttribute('data-v'); if (v) choose(v); });
    document.body.appendChild(box);
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-cookie-settings]')) { e.preventDefault(); box.hidden = false; box.querySelector('button').focus(); }
    });
    if (!read() && !gpc) box.hidden = false;
  }

  if (read() === 'accepted') loadTag();
  if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
