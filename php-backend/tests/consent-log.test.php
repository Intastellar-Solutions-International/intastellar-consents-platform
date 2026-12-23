<?php
// Consent log API for the WordPress plugin (cmp/consent-log.php) and its keys.
load_functions("$ROOT/cmp/consent-log.php", ['consentLogApiKey', 'consentLogWindow', 'consentLogChoices', 'consentLogRow']);
load_functions("$ROOT/analytics/settings/api-keys.php", ['apiKeyDisplayPrefix']);

const SAMPLE_KEY = 'inta_ck_0123456789abcdef0123456789abcdef01234567';

test('consent log reads the key from X-Api-Key or a Bearer header', function () {
    eq(consentLogApiKey(['HTTP_X_API_KEY' => ' ' . SAMPLE_KEY . ' ']), SAMPLE_KEY);
    eq(consentLogApiKey(['HTTP_AUTHORIZATION' => 'Bearer ' . SAMPLE_KEY]), SAMPLE_KEY);
    eq(consentLogApiKey(['REDIRECT_HTTP_AUTHORIZATION' => 'Bearer ' . SAMPLE_KEY]), SAMPLE_KEY);
});

test('consent log refuses anything that is not a key', function () {
    eq(consentLogApiKey([]), null);
    eq(consentLogApiKey(['HTTP_X_API_KEY' => 'inta_ck_short']), null);
    eq(consentLogApiKey(['HTTP_X_API_KEY' => SAMPLE_KEY . "' OR 1=1"]), null);
    // A dashboard JWT is not an API key.
    eq(consentLogApiKey(['HTTP_AUTHORIZATION' => 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig']), null);
});

test('consent log window defaults to the last 30 days', function () {
    eq(consentLogWindow(null, null, '2026-12-04'), ['2026-11-05', '2026-12-04']);
    eq(consentLogWindow('garbage', '2026-02-30', '2026-12-04'), ['2026-11-05', '2026-12-04']);
});

test('consent log window swaps reversed dates and caps at a year', function () {
    eq(consentLogWindow('2026-12-01', '2026-11-01', '2026-12-04'), ['2026-11-01', '2026-12-01']);
    eq(consentLogWindow('2020-01-01', '2026-12-01', '2026-12-04'), ['2025-12-01', '2026-12-01']);
});

test('consent log choices read the banner array, with "all" and missing categories', function () {
    eq(consentLogChoices('[{"type":"functional","checked":"checked"},{"type":"statics","checked":""}]'),
        ['necessary' => 'accepted', 'functional' => 'accepted', 'analytics' => 'declined', 'marketing' => 'missing']);
    eq(consentLogChoices('[{"type":"all","checked":true}]'),
        ['necessary' => 'accepted', 'functional' => 'accepted', 'analytics' => 'accepted', 'marketing' => 'accepted']);
    eq(consentLogChoices('[{"type":"all","checked":false},{"type":"marketing","checked":1}]'),
        ['necessary' => 'accepted', 'functional' => 'declined', 'analytics' => 'declined', 'marketing' => 'accepted']);
    eq(consentLogChoices('not json'),
        ['necessary' => 'accepted', 'functional' => 'missing', 'analytics' => 'missing', 'marketing' => 'missing']);
});

test('consent log rows are UTC ISO, drop query strings and blank values', function () {
    $row = consentLogRow([
        'uid' => 'abc123', 'consents_timestamp' => '2026-12-01 09:14:03', 'consent' => '[{"type":"all","checked":"1"}]',
        'url' => 'https://example.com/pricing?email=a@b.c#top', 'consent_method' => 'accept_all', 'regulation_applied' => 'GDPR',
        'country_code' => 'DK', 'region' => '-', 'language' => 'da', 'banner_config_version' => '',
    ]);
    eq($row['timestamp'], '2026-12-01T09:14:03Z');
    eq($row['visitor'], 'abc123');
    eq($row['page'], 'https://example.com/pricing');
    eq($row['region'], null);
    eq($row['bannerVersion'], null);
    eq(array_keys($row), ['timestamp', 'visitor', 'choices', 'method', 'regulation', 'country', 'region', 'language', 'page', 'bannerVersion', 'legalBasis']);
    eq($row['legalBasis'], null, 'not recorded');
});

test('api key list shows only the start of a key', function () {
    eq(apiKeyDisplayPrefix(SAMPLE_KEY), 'inta_ck_012345');
});
