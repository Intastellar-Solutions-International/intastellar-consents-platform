<?php
// The banner's legal basis lookup: which domains are tried, the cache, and what the banner gets.
load_functions("$ROOT/analytics/settings/_banner-config.php", ['normalizeBannerDomain']);
if (!defined('BANNER_LEGAL_BASIS_TTL')) define('BANNER_LEGAL_BASIS_TTL', 300);
if (!defined('DOMAIN_PATTERN')) define('DOMAIN_PATTERN', '/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/');
load_functions("$ROOT/analytics/settings/banner-legal-basis.php", ['legalBasisCandidateDomains', 'legalBasisCacheFresh', 'legalBasisForBanner', 'legalBasisCachePath']);

test('banner legal basis: a subdomain is looked up through its parents, never a bare suffix', function () {
    eq(legalBasisCandidateDomains('shop.asasoftware.aero'), ['shop.asasoftware.aero', 'asasoftware.aero']);
    eq(legalBasisCandidateDomains('asasoftware.aero'), ['asasoftware.aero']);
    eq(legalBasisCandidateDomains('a.b.example.co.uk'), ['a.b.example.co.uk', 'b.example.co.uk', 'example.co.uk']);
    eq(legalBasisCandidateDomains('shop.example.com.au'), ['shop.example.com.au', 'example.com.au']);
    eq(legalBasisCandidateDomains('example.co.uk'), ['example.co.uk']);
});

test('banner legal basis: only a normalised domain reaches the cache path', function () {
    eq(normalizeBannerDomain('https://www.AsaSoftware.aero/legal?x=1'), 'asasoftware.aero');
    eq(normalizeBannerDomain('../../etc/passwd'), null);
    eq(legalBasisCachePath('asasoftware.aero'), sys_get_temp_dir() . '/inta-banner-legal-basis/asasoftware.aero.json');
});

test('banner legal basis: the cache is fresh for 5 minutes', function () {
    eq(legalBasisCacheFresh(1000, 1299), true);
    eq(legalBasisCacheFresh(1000, 1300), false);
    eq(legalBasisCacheFresh(false, 1000), false, 'no cache file');
});

test('banner legal basis: the banner gets only what it reads', function () {
    $forms = ['id' => 'hubspot-forms', 'name' => 'HubSpot Forms', 'purpose' => 'functional', 'basis' => 'legitimate_interest', 'match' => ['hsforms\\.net'], 'notes' => 'internal'];
    eq(legalBasisForBanner(['services' => [$forms, ['id' => 'broken'], 'x']]), ['services' => [
        ['id' => 'hubspot-forms', 'name' => 'HubSpot Forms', 'purpose' => 'functional', 'basis' => 'legitimate_interest', 'match' => ['hsforms\\.net']],
    ]]);
    eq(legalBasisForBanner(null), ['services' => []]);
});
