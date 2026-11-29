// TezMail ads: Google AdSense display units only (no video, no auto ads).
// Fill these after AdSense approval. Empty client = no ads and no empty boxes.
window.TZ_ADS = { client: "ca-pub-8408669761802682", slotTop: "", slotBottom: "" };
(function () {
  var A = window.TZ_ADS;
  var premium = !!(localStorage.tz_paddr && localStorage.tz_ptoken);
  var boxes = document.querySelectorAll(".adbox");
  if (!A.client || premium) { boxes.forEach(function (b) { b.remove(); }); return; }
  if (!document.querySelector('script[src*="adsbygoogle.js"]')) {
  var s = document.createElement("script");
  s.async = true; s.crossOrigin = "anonymous";
  s.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" + A.client;
  document.head.appendChild(s);
  }
  boxes.forEach(function (b) {
    var slot = b.dataset.pos === "top" ? A.slotTop : A.slotBottom;
    if (!slot) { b.remove(); return; }
    b.innerHTML = '<div class="adlabel">Advertisement</div><ins class="adsbygoogle" style="display:block" data-ad-client="' + A.client + '" data-ad-slot="' + slot + '" data-ad-format="auto" data-full-width-responsive="true"></ins>';
    (window.adsbygoogle = window.adsbygoogle || []).push({});
  });
})();
