<?php
load_functions("$ROOT/consents/collect.php", ['legalBasisFramework', 'legalBasisRecord']);

test('consent legal basis: the regulation picks the Legal Basis Tracking row', function () {
    eq(legalBasisFramework('gdpr'), 'GDPR');
    eq(legalBasisFramework('ccpa'), 'CCPA');
    eq(legalBasisFramework('law25'), 'LAW25');
    eq(legalBasisFramework('uk_gdpr'), 'GDPR', 'no UK row: GDPR applies');
    eq(legalBasisFramework('swiss_fadp'), 'GDPR');
    eq(legalBasisFramework(''), null, 'no regulation applied');
});

test('consent legal basis: only the applied row, short ids only, null when nothing is set', function () {
    $purposes = ['GDPR' => ['analytics' => 'legitimate_interest', 'marketing' => 'consent', 'x' => "'; DROP"], 'CCPA' => ['analytics' => 'opt_out']];
    eq(legalBasisRecord($purposes, 'GDPR'), '{"framework":"GDPR","purposes":{"analytics":"legitimate_interest","marketing":"consent"}}');
    eq(legalBasisRecord($purposes, 'LGPD'), null);
    eq(legalBasisRecord(null, 'GDPR'), null);
    eq(legalBasisRecord(['GDPR' => ['analytics' => "consent'"]], 'GDPR'), null);
    eq(legalBasisRecord($purposes, null), null);
});
