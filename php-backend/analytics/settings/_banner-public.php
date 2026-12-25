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
function fetchLegalBasis(int $organisationId, string $domain = ''): ?array
{
    $settings = fetchBannerSettings($organisationId, $domain);
    return $settings ? $settings['legalBasis'] : null;
}

/**
 * Everything the platform serves the banner for an organisation, in one request:
 * ['legalBasis' => …, 'jurisdiction' => …]. Jurisdiction is { mode: "auto" } when the platform
 * sent none (an older platform). Null when the platform can't be reached.
 */
function fetchBannerSettings(int $organisationId, string $domain = ''): ?array
{
    // With the domain, an agency client's own settings win over the organisation's
    $ch = curl_init(LEGAL_BASIS_URL . $organisationId . ($domain !== '' ? '&domain=' . rawurlencode($domain) : ''));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    $body = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    if ($body === false || $status !== 200) return null;
    $data = json_decode($body, true);
    if (!is_array($data['legalBasis'] ?? null)) return null;
    return ['legalBasis' => $data['legalBasis'], 'jurisdiction' => is_array($data['jurisdiction'] ?? null) ? $data['jurisdiction'] : ['mode' => 'auto']];
}

/** The banner settings database, from db-config.php next to these files; null when it can't be reached. */
function bannerDb(): ?mysqli
{
    $config = is_file(__DIR__ . '/db-config.php') ? require __DIR__ . '/db-config.php' : null;
    if (!is_array($config)) return null;
    mysqli_report(MYSQLI_REPORT_OFF);
    $db = @mysqli_connect($config['host'] ?? '', $config['username'] ?? '', $config['password'] ?? '', $config['dbname'] ?? '');
    return $db ?: null;
}

/** The claims of an Intastellar Accounts token (plain JWT or base64 of one); null when unreadable or expired. */
function bannerTokenClaims(string $authorization): ?array
{
    if (!preg_match('/^Bearer\s+(\S+)$/i', $authorization, $m)) return null;
    $jwt = substr_count($m[1], '.') === 2 ? $m[1] : (string) base64_decode($m[1], true);
    $parts = explode('.', $jwt);
    if (count($parts) !== 3) return null;
    $claims = json_decode((string) base64_decode(strtr($parts[1], '-_', '+/')), true);
    if (!is_array($claims) || (isset($claims['exp']) && $claims['exp'] < time())) return null;
    return $claims;
}

/**
 * The email of the signed-in member of Intastellar Solutions (organisation 1, which runs the
 * platform), or null. The accounts service confirms the session and the membership, as
 * api/_member-auth.js does; the token's email must match the X-User-Email header.
 */
function platformAdminEmail(string $authorization, string $userEmail): ?string
{
    $claims = bannerTokenClaims($authorization);
    if (!$claims) return null;
    $email = null;
    foreach ([$claims['email'] ?? null, $claims['user']['email'] ?? null, $claims['data']['email'] ?? null, $claims['sub'] ?? null] as $candidate) {
        if (is_string($candidate) && strpos($candidate, '@') !== false) { $email = $candidate; break; }
    }
    if ($email && $userEmail && strcasecmp($email, $userEmail) !== 0) return null;
    $email = $email ?: $userEmail;
    if (!$email) return null;

    $ch = curl_init('https://apis.intastellarsolutions.com/analytics/settings/getOrganisation');
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_HTTPHEADER => ['Authorization: ' . $authorization, 'Content-Type: application/json'],
        CURLOPT_POSTFIELDS => json_encode(['organisationMember' => $email]),
    ]);
    $body = curl_exec($ch);
    $response = is_string($body) ? json_decode($body, true) : null;
    return isPlatformMember($response, $email) ? $email : null;
}

/** Whether a getOrganisation answer lists $email in organisation 1. */
function isPlatformMember($response, string $email): bool
{
    if (!is_array($response)) return false;
    $list = $response['organisations'] ?? $response['data'] ?? (array_values($response) === $response ? $response : []);
    foreach ((array) $list as $organisation) {
        if (!is_array($organisation) || (int) ($organisation['id'] ?? $organisation['organisationId'] ?? 0) !== 1) continue;
        if (!isset($organisation['users']) || !is_array($organisation['users'])) return true;
        foreach ($organisation['users'] as $user) {
            if (strcasecmp((string) ($user['email'] ?? ''), $email) === 0) return true;
        }
    }
    return false;
}
