// iPhone and Android are sent to their store by the redirects in vercel.json
// before this page loads. This catches what the server can't see from the
// user agent: an iPad in desktop mode reports "Macintosh", but it has a touch
// screen, which a real Mac doesn't.
(function () {
  var ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    location.replace('https://apps.apple.com/app/id6823286039');
  } else if (/Android/.test(ua)) {
    location.replace('https://play.google.com/store/apps/details?id=com.icopedia.app');
  }
})();
