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
  var BADGE_URL = "https://www.intastellar.eu";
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
    if (!host.attachShadow) return;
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

  function render(el) {
    if (el.__intaShield) return el.__intaShield;
    var sitekey = el.getAttribute("data-sitekey");
    var form = el.closest("form");
    var fieldName = el.getAttribute("data-response-field") || FIELD;

    var field = document.createElement("input");
    field.type = "hidden";
    field.name = fieldName;
    el.appendChild(field);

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
    el.appendChild(trap);
    renderBadge(el);

    var interactions = 0;
    ["pointerdown", "keydown", "input", "touchstart"].forEach(function (type) {
      (form || document).addEventListener(type, function (e) { if (e.isTrusted) interactions++; }, { capture: true, passive: true });
    });

    var solved = null;   // Promise<{ payload, number, expiresAt }>
    var lastPayload = null;

    function prepare() {
      var url = API + "/api/shield-challenge?sitekey=" + encodeURIComponent(sitekey || "");
      if (lastPayload) url += "&prev=" + encodeURIComponent(lastPayload);
      solved = fetch(url, { credentials: "omit" }).then(getJson).then(function (c) {
        lastPayload = c.payload;
        var expiresAt = Date.now() + (c.expiresIn - 60) * 1000;
        return solve(c).then(function (number) { return { payload: c.payload, number: number, expiresAt: expiresAt }; });
      });
      solved.catch(function (err) { console.warn("[IntaShield]", err.message); });
      return solved;
    }

    function fresh() {
      if (!solved) return prepare();
      return solved.then(function (s) { return s.expiresAt > Date.now() ? s : prepare(); }, prepare);
    }

    function execute() {
      return fresh().then(function (s) {
        solved = null; // each solution works once
        return fetch(API + "/api/shield-solve", {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({
            payload: s.payload,
            number: s.number,
            signals: { interactions: interactions, webdriver: navigator.webdriver === true, honeypot: hp.value }
          })
        }).then(getJson);
      }).then(function (r) {
        field.value = r.token;
        return r.token;
      });
    }

    if (form && el.getAttribute("data-mode") !== "manual") {
      var passing = false, pending = false;
      form.addEventListener("submit", function (e) {
        if (passing || e.defaultPrevented) return;
        e.preventDefault();
        if (pending) return;
        pending = true;
        var submitter = e.submitter;
        execute().catch(function (err) {
          // Submit anyway: the site's backend rejects the missing token and
          // can show its own message, instead of the button doing nothing.
          console.warn("[IntaShield]", err.message);
          field.value = "";
        }).then(function () {
          pending = false;
          passing = true;
          try {
            if (form.requestSubmit) {
              form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
            } else {
              if (submitter && submitter.name) {
                var s = document.createElement("input");
                s.type = "hidden"; s.name = submitter.name; s.value = submitter.value;
                form.appendChild(s);
              }
              form.submit();
            }
          } finally {
            passing = false;
          }
        });
      });
    }

    var api = { execute: execute, field: field };
    el.__intaShield = api;
    prepare();
    return api;
  }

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

  window.IntaShield = {
    render: function (target) { widgetFor(target); },
    execute: function (target) { return widgetFor(target).execute(); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderAll);
  else renderAll();
})();
`;
