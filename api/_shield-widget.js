// Browser side of Shield, served by api/shield-widget.js. Plain ES2017, no
// build step: it runs as-is on customer sites.
//
//   <script src="https://analytics.consentsmanagement.com/api/shield-widget" async defer></script>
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
export const WIDGET_SCRIPT = `(function () {
  "use strict";
  if (window.IntaShield) return;

  var script = document.currentScript;
  var API = script && script.src ? new URL(script.src).origin : "https://analytics.consentsmanagement.com";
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
  var SHIELD_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V5l-8-3Z"/><path d="m9 12 2 2 4-4"/></svg>';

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
      "a{display:inline-flex;align-items:center;gap:4px;font:11px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
      "color:inherit;opacity:.7;text-decoration:none}" +
      "a:hover,a:focus-visible{opacity:1;text-decoration:underline}" +
      "svg{width:12px;height:12px;flex:none}";
    var link = document.createElement("a");
    link.href = BADGE_URL;
    link.target = "_blank";
    link.rel = "noopener";
    link.innerHTML = SHIELD_ICON;
    link.appendChild(document.createTextNode(badgeText()));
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
    var solved = null;      // Promise<{ payload, number, expiresAt }> for the next token
    var lastPayload = null; // carries the first challenge's start time into renewals
    var stale = false;      // a token was handed out: prepare a new solution on the next interaction

    function scope() { return el.closest("form") || el; }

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

    // One token per submission: each call solves (or reuses the prepared
    // solution), sends the submit-time signals and fills the hidden field.
    function execute() {
      ensureParts();
      return fresh().then(function (s) {
        solved = null;
        stale = true;
        return fetch(API + "/api/shield-solve", {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({
            payload: s.payload,
            number: s.number,
            signals: { interactions: interactions, webdriver: navigator.webdriver === true, honeypot: parts.hp.value }
          })
        }).then(getJson);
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

  window.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || form.tagName !== "FORM") return;
    var w = widgetInForm(form);
    if (!w || w.manual || w.passing) return;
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
    // <script src="…/shield-widget?onload=myFn"> calls myFn once the API exists.
    var onload = script && script.src ? new URL(script.src).searchParams.get("onload") : null;
    if (onload && typeof window[onload] === "function") window[onload]();
    emit(window, "inta-shield:ready", {});
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
`;
