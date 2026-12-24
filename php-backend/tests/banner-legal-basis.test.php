<?php
// The banner's legal basis lookup: which domains are tried, the cache, and what the banner gets.
load_functions("$ROOT/analytics/settings/_banner-public.php", ['normalizeBannerDomain']);
if (!defined('BANNER_LEGAL_BASIS_TTL')) define('BANNER_LEGAL_BASIS_TTL', 300);
if (!defined('DOMAIN_PATTERN')) define('DOMAIN_PATTERN', '/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/');
load_functions("$ROOT/analytics/settings/banner-legal-basis.php", ['legalBasisCandidateDomains', 'legalBasisCacheFresh', 'legalBasisForBanner', 'jurisdictionForBanner', 'legalBasisCachePath']);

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
    eq(legalBasisForBanner(['services' => [], 'purposes' => [
        'GDPR' => ['analytics' => 'legitimate_interest', 'marketing' => 'consent', 'x' => '<b>'],
        'bad key' => ['analytics' => 'consent'],
    ]]), ['services' => [], 'purposes' => ['GDPR' => ['analytics' => 'legitimate_interest', 'marketing' => 'consent']]]);
});

load_functions("$ROOT/analytics/settings/_banner-public.php", ['bannerTokenClaims', 'isPlatformMember']);

test('domain owner: only a member of organisation 1 passes', function () {
    eq(isPlatformMember([['id' => 1, 'users' => [['email' => 'Felix@x.dk']]]], 'felix@x.dk'), true);
    eq(isPlatformMember(['organisations' => [['id' => 7, 'users' => [['email' => 'a@x.dk']]]]], 'a@x.dk'), false, 'a client member');
    eq(isPlatformMember([['id' => 1, 'users' => [['email' => 'other@x.dk']]]], 'a@x.dk'), false, 'not in its users');
    eq(isPlatformMember('Err_Login_Expired', 'a@x.dk'), false);
    eq(isPlatformMember(null, 'a@x.dk'), false);
});

test('domain owner: token claims from a plain or base64-wrapped JWT, never an expired one', function () {
    $payload = rtrim(strtr(base64_encode(json_encode(['email' => 'a@x.dk', 'exp' => time() + 60])), '+/', '-_'), '=');
    $jwt = "h.$payload.s";
    eq(bannerTokenClaims("Bearer $jwt")['email'], 'a@x.dk');
    eq(bannerTokenClaims('Bearer ' . base64_encode($jwt))['email'], 'a@x.dk');
    $old = rtrim(strtr(base64_encode(json_encode(['email' => 'a@x.dk', 'exp' => time() - 1])), '+/', '-_'), '=');
    eq(bannerTokenClaims("Bearer h.$old.s"), null);
    eq(bannerTokenClaims('Basic abc'), null);
});

test('banner jurisdiction: managed only when the platform says so, known banner types only', function () {
    eq(jurisdictionForBanner(null), ['mode' => 'auto']);
    eq(jurisdictionForBanner(['mode' => 'auto', 'frameworks' => []]), ['mode' => 'auto']);
    eq(jurisdictionForBanner(['mode' => 'managed']), ['mode' => 'auto'], 'no frameworks: auto');
    $j = jurisdictionForBanner(['mode' => 'managed', 'frameworks' => [
        'GDPR' => ['enabled' => true, 'bannerType' => 'opt-in'],
        'CCPA' => ['enabled' => true, 'bannerType' => '<script>'],
        'LGPD' => ['enabled' => 'yes'],
        'bad key' => ['enabled' => true],
    ]]);
    eq($j['mode'], 'managed');
    eq((array) $j['frameworks'], [
        'GDPR' => ['enabled' => true, 'bannerType' => 'opt-in'],
        'CCPA' => ['enabled' => true, 'bannerType' => 'auto'],
        'LGPD' => ['enabled' => false, 'bannerType' => 'auto'],
    ]);
    eq(json_encode(jurisdictionForBanner(['mode' => 'managed', 'frameworks' => []])), '{"mode":"managed","frameworks":{}}', 'an object, never []');
});
