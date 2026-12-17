// The embed script's dataLayer bridge (api/a.js): GA4, gtag() and Universal
// Analytics pushes, line items, and one install for every visitor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "./_harness.mjs";
import { EMBED_SCRIPT } from "../api/a.js";

function bridge() {
    const src = EMBED_SCRIPT;
    const fn = (name) => {
        const i = src.indexOf("function " + name + "(");
        let d = 0, j = src.indexOf("{", i);
        for (; j < src.length; j++) { if (src[j] === "{") d++; else if (src[j] === "}" && --d === 0) break; }
        return src.slice(i, j + 1);
    };
    const code = [fn("getPath"), fn("safeNum"), fn("safeStr"), src.slice(src.indexOf("var dlRules=null"), src.indexOf("// Installed once")),
        fn("installDataLayerListener"), "return installDataLayerListener;"].join("\n");
    const calls = [];
    const window = { dataLayer: [] };
    const install = new Function("window", "track", code)(window, (n, o) => calls.push([n, o]));
    return { window, install, calls };
}

test("dataLayer bridge: Universal Analytics eec.purchase with string revenue, fixed currency and products", () => {
    const { window, install, calls } = bridge();
    window.dataLayer.push({ event: "eec.purchase", ecommerce: { purchase: { actionField: { id: "PK-1", revenue: "664.00" }, products: [{ id: "ADULT", name: "Voksen", category: "Billet", price: "200", quantity: 2 }] } } });
    install([{ datalayerEvent: "eec.purchase", mapsToName: "purchase", currencyPath: "DKK" }]);
    assert.equal(calls.length, 1, "pushed before the rules arrived — replayed once");
    const [name, o] = calls[0];
    assert.equal(name, "purchase");
    assert.deepEqual([o.value, o.currency, o.transactionId], [664, "DKK", "PK-1"]);
    assert.deepEqual(o.products, [{ id: "ADULT", name: "Voksen", category: "Billet", variant: undefined, quantity: 2, price: 200, date: undefined }]);
});

test("dataLayer bridge: GA4 items and gtag() pushes; a second install neither replays nor double-counts", () => {
    const { window, install, calls } = bridge();
    const rules = [{ datalayerEvent: "purchase", mapsToName: "purchase", valuePath: "ecommerce.value", itemsPath: "ecommerce.items" }];
    install(rules);
    install(rules);
    window.dataLayer.push({ event: "purchase", ecommerce: { value: 332, currency: "DKK", transaction_id: "PK-2", items: [{ item_id: "BIKE", item_name: "Cykel", quantity: 1, price: 132, departure_date: "2026-07-14" }] } });
    window.dataLayer.push({ 0: "event", 1: "purchase", 2: { value: 99, currency: "EUR", transaction_id: "PK-3" }, length: 3 });
    assert.deepEqual(calls.map(([, o]) => [o.transactionId, o.value, o.currency]), [["PK-2", 332, "DKK"], ["PK-3", 99, "EUR"]]);
    assert.equal(calls[0][1].products[0].date, "2026-07-14");
    assert.equal(calls[0][1].products[0].id, "BIKE");
});

test("dataLayer bridge: installed from the config every visitor fetches, not only after consent", () => {
    const a = readFileSync(new URL("../api/a.js", import.meta.url), "utf8");
    const early = a.slice(a.indexOf("var _ownDomains=[];"), a.indexOf("// Dot-path walk"));
    assert.match(early, /installDataLayerListener\(cfg\.datalayerRules\)/);
});

test("dataLayer rules API: dotted event names and an items path are accepted", () => {
    const api = readFileSync(new URL("../api/analytics-datalayer-rules.js", import.meta.url), "utf8");
    assert.match(api, /DL_EVENT_RE = \/\^\[a-z0-9_\.:-\]/);
    assert.match(api, /items_path\s+= EXCLUDED\.items_path/);
});
