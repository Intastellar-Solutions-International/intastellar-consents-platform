<?php
/**
 * The parts of the banner config code that need no login: reading a domain and the
 * organisation's legal basis block from the platform. banner-legal-basis.php is public
 * (the banner calls it from every site), so it loads only this file, never the auth code,
 * which rejects requests without a token. _banner-config.php loads it too.
 */

const LEGAL_BASIS_URL = 'https://www.intastellarconsents.com/api/legal-basis?organisation=';
const DOMAIN_PATTERN = '/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/';

/** "https://www.Exämple.com/x" → "xn--exmple-cua.com"; null when it isn't a domain. Only these ever reach a file path. */
function normalizeBannerDomain($raw): ?string
{
    // mbstring isn't on every server; idn_to_ascii lowercases non-ASCII letters anyway
    $host = function_exists('mb_strtolower') ? mb_strtolower(trim((string) $raw)) : strtolower(trim((string) $raw));
    $host = preg_replace('#^[a-z][a-z0-9+.-]*://#', '', $host);
    $host = preg_split('#[/?\#:]#', $host)[0];
    $host = preg_replace('/^www\./', '', rtrim($host, '.'));
    if ($host === '') return null; // idn_to_ascii throws on an empty string in PHP 8
    $ascii = function_exists('idn_to_ascii') ? idn_to_ascii($host, IDNA_DEFAULT, INTL_IDNA_VARIANT_UTS46) : $host;
    return ($ascii && preg_match(DOMAIN_PATTERN, $ascii)) ? $ascii : null;
}

/** The organisation's block from the platform. Null when it can't be read, so callers leave files alone. */
function fetchLegalBasis(int $organisationId): ?array
{
    $ch = curl_init(LEGAL_BASIS_URL . $organisationId);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($body === false || $status !== 200) return null;
    $data = json_decode($body, true);
    return is_array($data['legalBasis'] ?? null) ? $data['legalBasis'] : null;
}
