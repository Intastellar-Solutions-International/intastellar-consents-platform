// Browser side of Shield, served by api/shield-widget.js. Plain ES2017, no
// build step: it runs as-is on customer sites.
//
//   <script src="https://shield.cdn.intastellar.eu/shield" async defer></script>
//   <form method="post">
//     ...
//     <div class="inta-shield" data-sitekey="shk_…"></div>
//   </form>
//
// Where the div is placed, it shows a small "Protected by Intastellar Shield"
// badge (in a shadow root, so the site's CSS can't break it, in the page's
// language and the surrounding text colour).
//
// On page load it fetches a challenge and solves it in the background. On
// submit it sends the solution and a few signals to /api/shield-solve, puts
// the token in a hidden "inta-shield-response" field and submits the form.
// For forms sent with fetch/XHR use data-mode="manual" and
// `await IntaShield.execute(form)` to get a token.
// data-action="contact" names the form: siteverify reports it as `action`,
// the dashboard filters by it, and it can have its own pass mark.
// Test site keys (shk_test_always_pass / shk_test_always_block) work on any page.
export const WIDGET_SCRIPT = `(function () {
  "use strict";
  if (window.IntaShield) return;

  var script = document.currentScript;
  var API = script && script.src ? new URL(script.src).origin : "https://shield.cdn.intastellar.eu";
  var FIELD = "inta-shield-response";
  var HONEYPOT = "inta_shield_hp";
  var enc = new TextEncoder();

  // Working product name: change it here and in BADGE_TEXT only.
  var PRODUCT = "Intastellar Shield";
  var BADGE_URL = "https://www.intastellar.eu/shield";
  var BADGE_TEXT = {
    en: "Protected by {name}", da: "Beskyttet af {name}", de: "Geschützt durch {name}",
    sv: "Skyddat av {name}", nb: "Beskyttet av {name}", nl: "Beschermd door {name}",
    fr: "Protégé par {name}", es: "Protegido por {name}", it: "Protetto da {name}",
    pl: "Chronione przez {name}"
  };
  // The Intastellar Shield symbol (src/icons/shield-icon.svg). Its gradient ids
  // stay unique because every badge sits in its own shadow root.
  var SHIELD_ICON = "<svg aria-hidden='true' focusable='false' xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' viewBox='0 0 614.646 283.617'><defs><style> .cls-1{fill:url(#linear-gradient-1);opacity:0.82} .cls-2{fill:url(#linear-gradient-2)} .cls-3{fill:url(#linear-gradient-3)} .cls-4{fill:url(#linear-gradient-4)} </style><linearGradient id='linear-gradient-1' x1='67.536' y1='38.261' x2='575.033' y2='232.283' gradientUnits='userSpaceOnUse'><stop offset='0' stop-color='#bc9a4d'/><stop offset='0.9088' stop-color='#7d6425'/><stop offset='1' stop-color='#765e21'/></linearGradient><linearGradient id='linear-gradient-2' x1='67.861' y1='46.912' x2='555.018' y2='245.464' gradientUnits='userSpaceOnUse'><stop offset='0' stop-color='#b8974b'/><stop offset='1' stop-color='#97752d'/></linearGradient><linearGradient id='linear-gradient-3' x1='207.795' y1='94.006' x2='697.755' y2='220.429' gradientUnits='userSpaceOnUse'><stop offset='0' stop-color='#c09d50'/><stop offset='1' stop-color='#725b21'/></linearGradient><linearGradient id='linear-gradient-4' x1='458.702' y1='29.241' x2='515.2' y2='67.762' gradientUnits='userSpaceOnUse'><stop offset='0' stop-color='#757c81'/><stop offset='1' stop-color='#4d5456'/></linearGradient></defs><g id='Intastellar_Consents' data-name='Intastellar Consents'><g><g><g><g><g><path d='M170.34 103.869 C205.999 120.225 260.888 144.771 313.34 162.355 C389.961 188.041 468.456 204.621 485.213 206.61 C620.617 222.684 455.126 155.49 455.126 155.49 C455.126 155.49 496.97 179.543 464.332 175.442 C411.33 168.78 240.161 117.562 195.672 91.628 C136.254 56.99 202.158 71.274 202.158 71.274 C202.158 71.274 173.902 63.348 137.679 57.074 C130.776 55.878 125.165 55.319 120.775 55.319 C92.542 55.321 114.881 78.431 170.34 103.869 Z' class='cls-1'/><path d='M142.266 53.159 C108.065 46.195 56.226 36.633 29.435 36.634 C25.746 36.635 22.527 36.816 19.899 37.211 C-64.084 49.819 134.02 128.921 310.363 191.566 C407.518 226.08 486.22 240.942 544.435 244.954 C735.023 258.091 477.208 163.356 477.208 163.356 C477.208 163.356 588.985 214.687 538.473 217.623 C505.627 219.532 424.077 201.583 316.792 167.978 C238.13 143.339 160.486 107.708 123.244 85.977 C60.739 49.505 105.579 50.384 141.938 54.927' class='cls-2'/></g><path d='M204.559 72.259 L329.716 0 L454.786 72.209 L456.178 77.97 C456.511 79.35 459.249 91.406 459.427 108.82 C459.582 123.912 457.815 142.824 451.084 162.336 L450.483 163.568 C450.483 163.568 450.532 163.595 450.624 163.649 C450.612 163.683 450.599 163.718 450.587 163.753 C442.657 162.234 433.429 160.211 423.299 157.792 C430.496 139.486 431.976 121.538 431.771 108.341 C431.65 100.521 430.934 94.168 430.308 90.001 L329.716 31.925 L229.215 89.949 C228.958 91.816 228.689 94.112 228.466 96.775 C226.055 95.784 223.731 94.806 221.501 93.846 C213.732 90.498 207.107 87.35 202.062 84.545 C202.594 80.993 203.075 78.751 203.216 78.136 Z M213.032 172.672 C211.867 170.012 210.802 167.353 209.828 164.704 C222.98 169.681 236.323 174.651 249.731 179.578 C252.998 183.723 256.676 187.926 260.598 192.09 C270.728 202.843 282.554 213.426 293.596 222.573 C308.166 234.644 321.708 244.548 329.753 250.237 C337.848 244.564 351.496 234.672 366.176 222.607 C367.052 221.886 367.933 221.158 368.816 220.423 C379.737 223.655 390.38 226.624 400.74 229.344 C395.125 234.415 389.388 239.317 383.731 243.966 C359.564 263.829 337.739 278.288 337.34 278.552 L329.68 283.617 L322.042 278.519 C321.646 278.255 299.972 263.759 275.957 243.863 C263.35 233.418 250.337 221.702 239.183 209.673 C227.76 197.353 218.325 184.758 213.032 172.672 Z' class='cls-3'/></g><path d='M449.508 43.158 C466.996 53.012 480.828 68.597 488.457 87.364 C506.118 85.222 519.805 70.178 519.805 51.934 C519.805 32.219 503.824 16.242 484.112 16.242 C467.425 16.242 453.416 27.688 449.508 43.158 Z' class='cls-4'/></g></g></g></g></svg>";

  // ── Behaviour ─────────────────────────────────────────────────────────
  // Page-wide mouse movement, reduced to counts as it happens: no path,
  // position or timing is kept or sent. Read by each widget at submit.
  var mouse = { moves: 0, jumps: 0, x: null, y: null, t: 0, sx: 0, sy: 0, len: 0, pts: 0, segs: 0, straight: 0 };
  function endSegment() {
    if (mouse.pts >= 8 && mouse.len > 0) {
      mouse.segs++;
      var dx = mouse.x - mouse.sx, dy = mouse.y - mouse.sy;
      if (Math.sqrt(dx * dx + dy * dy) / mouse.len > 0.999) mouse.straight++;
    }
  }
  document.addEventListener("mousemove", function (e) {
    if (!e.isTrusted) return;
    if (mouse.moves < 100000) mouse.moves++;
    if (mouse.x === null || e.timeStamp - mouse.t > 150) {
      if (mouse.x !== null) endSegment();
      mouse.sx = e.clientX; mouse.sy = e.clientY; mouse.len = 0; mouse.pts = 1;
    } else {
      var dx = e.clientX - mouse.x, dy = e.clientY - mouse.y, d = Math.sqrt(dx * dx + dy * dy);
      if (d > 400) mouse.jumps++;
      mouse.len += d;
      mouse.pts++;
    }
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.t = e.timeStamp;
  }, { capture: true, passive: true });

  // Signs of a headless browser, checked once.
  var headlessFlags = null;
  function headless() {
    if (headlessFlags) return headlessFlags;
    var f = [];
    try {
      var ua = navigator.userAgent;
      if (navigator.languages && navigator.languages.length === 0) f.push("no-languages");
      if (window.outerWidth === 0 && window.outerHeight === 0) f.push("zero-window");
      var chromium = /Chrome/.test(ua) && !/Edg|OPR|SamsungBrowser|YaBrowser/.test(ua);
      if (chromium && !window.chrome) f.push("no-chrome-object");
      var gl = document.createElement("canvas").getContext("webgl");
      var renderer = "";
      if (gl && chromium) {
        var info = gl.getExtension("WEBGL_debug_renderer_info");
        if (info) renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
      } else if (gl) {
        renderer = String(gl.getParameter(gl.RENDERER));
      }
      if (/SwiftShader|llvmpipe/i.test(renderer)) f.push("software-gl");
      var lose = gl && gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    } catch (err) { /* ignore */ }
    headlessFlags = f;
    return f;
  }

  function badgeText() {
    var lang = (document.documentElement.lang || navigator.language || "en").toLowerCase().slice(0, 2);
    if (lang === "no" || lang === "nn") lang = "nb";
    return (BADGE_TEXT[lang] || BADGE_TEXT.en).replace("{name}", PRODUCT);
  }

  function renderBadge(el) {
    var host = document.createElement("span");
    // Without a shadow root the badge's styles would leak into the page.
    if (!host.attachShadow) return null;
    host.className = "inta-shield-badge";
    var root = host.attachShadow({ mode: "open" });
    var style = document.createElement("style");
    style.textContent =
      ":host{display:block!important;margin:6px 0!important}" +
      "a{display:inline-flex;align-items:center;gap:5px;font:11px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
      "color:inherit;text-decoration:none}" +
      "span{opacity:.7}" +
      "a:hover span,a:focus-visible span{opacity:1;text-decoration:underline}" +
      // The symbol is about 2.2x wider than high; below 14px it turns into a swoosh.
      "svg{width:30px;height:14px;flex:none;display:block}";
    var link = document.createElement("a");
    link.href = BADGE_URL;
    link.target = "_blank";
    link.rel = "noopener";
    link.innerHTML = SHIELD_ICON;
    var text = document.createElement("span");
    text.textContent = badgeText();
    link.appendChild(text);
    root.appendChild(style);
    root.appendChild(link);
    el.appendChild(host);
    return host;
  }

  function hex(buf) {
    var b = new Uint8Array(buf), s = "";
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
    return s;
  }

  // Hashes in batches and yields between them, so the page stays responsive.
  function solve(c) {
    return new Promise(function (resolve, reject) {
      var n = 0;
      function step() {
        var batch = [];
        for (var i = 0; i < 500 && n <= c.max; i++, n++) batch.push(n);
        if (!batch.length) return reject(new Error("unsolvable challenge"));
        Promise.all(batch.map(function (k) {
          return crypto.subtle.digest("SHA-256", enc.encode(c.salt + k)).then(function (d) {
            return hex(d) === c.challenge ? k : -1;
          });
        })).then(function (found) {
          for (var j = 0; j < found.length; j++) if (found[j] >= 0) return resolve(found[j]);
          setTimeout(step, 0);
        }, reject);
      }
      step();
    });
  }

  function getJson(res) {
    return res.json().then(function (body) {
      if (!res.ok) throw new Error(body && body.error || ("HTTP " + res.status));
      return body;
    });
  }

  function emit(target, name, detail) {
    try { target.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: detail })); } catch (e) { /* old browsers */ }
  }

  function makeParts(el, fieldName) {
    var field = document.createElement("input");
    field.type = "hidden";
    field.name = fieldName;

    // Invisible to people and screen readers; bots that fill every input fill it.
    var trap = document.createElement("div");
    trap.setAttribute("aria-hidden", "true");
    trap.style.cssText = "position:absolute!important;left:-10000px!important;top:auto!important;width:1px!important;height:1px!important;overflow:hidden!important;";
    var hp = document.createElement("input");
    hp.type = "text";
    hp.name = HONEYPOT;
    hp.tabIndex = -1;
    hp.autocomplete = "off";
    trap.appendChild(hp);
    return { field: field, trap: trap, hp: hp };
  }

  function render(el) {
    if (el.__intaShield) return el.__intaShield;
    var sitekey = el.getAttribute("data-sitekey");
    var manual = el.getAttribute("data-mode") === "manual";
    var parts = makeParts(el, el.getAttribute("data-response-field") || FIELD);
    var badgeHost = null;

    // React and other frameworks own this div and can drop children they
    // didn't render (hydration, re-renders): put ours back when that happens.
    function ensureParts() {
      if (!el.contains(parts.field)) el.appendChild(parts.field);
      if (!el.contains(parts.trap)) el.appendChild(parts.trap);
      if (!badgeHost || !el.contains(badgeHost)) badgeHost = renderBadge(el);
    }
    ensureParts();
    if (window.MutationObserver) new MutationObserver(ensureParts).observe(el, { childList: true });

    var interactions = 0;
    // Clicks and typing in this form, as counts (see the Behaviour section).
    var beh = { clicks: 0, teleports: 0, centre: 0, keys: 0, kn: 0, kmean: 0, km2: 0, lastKey: 0 };
    var typedIn = window.WeakSet ? new WeakSet() : null;
    var solved = null;      // Promise<{ payload, number, expiresAt }> for the next token
    var lastPayload = null; // carries the first challenge's start time into renewals
    var stale = false;      // a token was handed out: prepare a new solution on the next interaction

    function scope() { return el.closest("form") || el; }

    function note(type, e) {
      if (type === "pointerdown" && e.pointerType === "mouse") {
        beh.clicks++;
        var dx = mouse.x === null ? 1e4 : e.clientX - mouse.x, dy = mouse.y === null ? 1e4 : e.clientY - mouse.y;
        if (Math.sqrt(dx * dx + dy * dy) > 30) beh.teleports++;
        var r = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : null;
        if (r && r.width > 4 && Math.abs(e.clientX - (r.left + r.width / 2)) < 1 && Math.abs(e.clientY - (r.top + r.height / 2)) < 1) beh.centre++;
      } else if (type === "keydown" && !e.repeat) {
        beh.keys++;
        var gap = e.timeStamp - beh.lastKey;
        if (beh.lastKey && gap < 1500) {
          // Running mean and variance of the gaps between keys.
          beh.kn++;
          var delta = gap - beh.kmean;
          beh.kmean += delta / beh.kn;
          beh.km2 += delta * (gap - beh.kmean);
        }
        beh.lastKey = e.timeStamp;
      } else if (type === "input" && typedIn) {
        typedIn.add(e.target);
      }
    }

    function behaviour() {
      var untyped = 0;
      var boxes = scope().querySelectorAll("textarea");
      for (var i = 0; i < boxes.length; i++) {
        if (typedIn && boxes[i].value.length >= 20 && !typedIn.has(boxes[i])) untyped++;
      }
      var sd = beh.kn > 1 ? Math.sqrt(beh.km2 / (beh.kn - 1)) : 0;
      return {
        mm: mouse.moves, jp: mouse.jumps, sg: mouse.segs, ls: mouse.straight,
        md: beh.clicks, tp: beh.teleports, cc: beh.centre,
        kd: beh.keys, kn: beh.kn, kcv: beh.kn > 1 && beh.kmean > 0 ? Math.round((sd / beh.kmean) * 1000) / 1000 : null,
        nt: untyped, hd: document.visibilityState === "hidden", hl: headless()
      };
    }

    function prepare() {
      var url = API + "/api/shield-challenge?sitekey=" + encodeURIComponent(sitekey || "");
      if (lastPayload) url += "&prev=" + encodeURIComponent(lastPayload);
      stale = false;
      solved = fetch(url, { credentials: "omit" }).then(getJson).then(function (c) {
        lastPayload = c.payload;
        var expiresAt = Date.now() + (c.expiresIn - 60) * 1000;
        return solve(c).then(function (number) { return { payload: c.payload, number: number, expiresAt: expiresAt }; });
      });
      solved.catch(function (err) { console.warn("[IntaShield]", err.message); });
      return solved;
    }

    function fresh() {
      if (!solved || stale) return prepare();
      return solved.then(function (s) { return s.expiresAt > Date.now() ? s : prepare(); }, prepare);
    }

    // People interact before they submit. Counted on the form (or the widget
    // when there's none), looked up at event time since frameworks move things.
    ["pointerdown", "keydown", "input", "touchstart", "focusin"].forEach(function (type) {
      document.addEventListener(type, function (e) {
        if (!e.isTrusted || !scope().contains(e.target)) return;
        if (type !== "focusin") interactions++;
        note(type, e);
        if (!solved || stale) prepare();
      }, { capture: true, passive: true });
    });

    // Solve once the form is on screen (or touched, above), not for every
    // hidden modal or form further down the page.
    if (window.IntersectionObserver) {
      var io = new IntersectionObserver(function (entries) {
        if (entries.some(function (en) { return en.isIntersecting; })) {
          io.disconnect();
          if (!solved) prepare();
        }
      });
      io.observe(scope());
    } else {
      prepare();
    }

    // When the server is unsure it answers with a harder challenge instead
    // of a token; solving that one gets the token.
    function redeem(payload, number, signals) {
      return fetch(API + "/api/shield-solve", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ payload: payload, number: number, signals: signals, action: el.getAttribute("data-action") || undefined })
      }).then(getJson).then(function (r) {
        if (r.token || !r.challenge) return r;
        return solve(r.challenge).then(function (n) { return redeem(r.challenge.payload, n, signals); });
      });
    }

    // One token per submission: each call solves (or reuses the prepared
    // solution), sends the submit-time signals and fills the hidden field.
    function execute() {
      ensureParts();
      return fresh().then(function (s) {
        solved = null;
        stale = true;
        return redeem(s.payload, s.number, { interactions: interactions, webdriver: navigator.webdriver === true, honeypot: parts.hp.value, b: behaviour() });
      }).then(function (r) {
        parts.field.value = r.token;
        emit(el, "inta-shield:token", { token: r.token });
        var cb = el.getAttribute("data-callback");
        if (cb && typeof window[cb] === "function") window[cb](r.token);
        return r.token;
      });
    }

    function reset() {
      parts.field.value = "";
      solved = null;
      prepare();
    }

    var api = {
      el: el, manual: manual, execute: execute, reset: reset,
      getResponse: function () { return parts.field.value; },
      passing: false, pending: false
    };
    el.__intaShield = api;
    return api;
  }

  // ── Submits ───────────────────────────────────────────────────────────
  // Caught on window in the capture phase, before any of the site's own
  // handlers (form listeners, React's root listener, AJAX code that calls
  // preventDefault). The first submit is held while a fresh token is made,
  // then the form is submitted again; that second submit runs the site's
  // handlers as usual, with the token already in the form. Every attempt
  // gets a new token, so AJAX forms can be sent again after an error.
  function widgetInForm(form) {
    var el = form.querySelector(".inta-shield[data-sitekey]");
    return el ? render(el) : null;
  }

  function resubmit(form, submitter) {
    if (form.requestSubmit) {
      form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
      return;
    }
    // Old browsers: form.submit() skips submit handlers and the button's value.
    if (submitter && submitter.name) {
      var s = document.createElement("input");
      s.type = "hidden"; s.name = submitter.name; s.value = submitter.value;
      form.appendChild(s);
    }
    form.submit();
  }

  // Async validators (aspnet-client-validation in Umbraco Forms and ASP.NET
  // sites, some React form libraries) cancel our re-submit, validate, then
  // submit once more on their own. That submit carries the token we just
  // made, so it goes through once instead of starting another solve (which
  // looped forever). Only shortly after our re-submit, and only while the
  // field still holds that token, so a later retry still gets a new token.
  var HANDOFF_MS = 2000;

  window.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || form.tagName !== "FORM") return;
    var w = widgetInForm(form);
    if (!w || w.manual || w.passing) return;
    var handoff = w.handoff;
    w.handoff = null;
    if (handoff && Date.now() < handoff.until && handoff.token && w.getResponse() === handoff.token) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (w.pending) return;
    w.pending = true;
    var submitter = e.submitter;
    w.execute().catch(function (err) {
      // Submit anyway: the site's backend rejects the missing token and
      // can show its own message, instead of the button doing nothing.
      console.warn("[IntaShield]", err.message);
    }).then(function () {
      w.pending = false;
      w.passing = true;
      w.handoff = { token: w.getResponse(), until: Date.now() + HANDOFF_MS };
      try { resubmit(form, submitter); } finally { w.passing = false; }
    });
  }, true);

  // ── Finding widgets ───────────────────────────────────────────────────
  function widgetFor(target) {
    if (typeof target === "string") target = document.querySelector(target);
    if (!target) throw new Error("IntaShield: element not found");
    var el = target.classList && target.classList.contains("inta-shield") ? target : target.querySelector(".inta-shield");
    if (!el) throw new Error("IntaShield: no .inta-shield element in target");
    return render(el);
  }

  function renderAll() {
    var els = document.querySelectorAll(".inta-shield[data-sitekey]");
    for (var i = 0; i < els.length; i++) render(els[i]);
  }

  // Widgets added later (React/Next mounting, modals, steps of a wizard),
  // batched to one scan per frame.
  var scanQueued = false;
  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    (window.requestAnimationFrame || setTimeout)(function () { scanQueued = false; renderAll(); });
  }

  window.IntaShield = {
    render: function (target) { widgetFor(target); },
    execute: function (target) { return widgetFor(target).execute(); },
    getResponse: function (target) { return widgetFor(target).getResponse(); },
    reset: function (target) { widgetFor(target).reset(); }
  };

  function start() {
    renderAll();
    if (window.MutationObserver) {
      new MutationObserver(queueScan).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-sitekey"] });
    }
    // <script src="…/shield?onload=myFn"> calls myFn once the API exists.
    var onload = script && script.src ? new URL(script.src).searchParams.get("onload") : null;
    if (onload && typeof window[onload] === "function") window[onload]();
    emit(window, "inta-shield:ready", {});
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
`;
