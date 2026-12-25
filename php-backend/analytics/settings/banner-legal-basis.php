<?php
/**
 * GET /analytics/settings/banner-legal-basis?domain=example.com
 *   → { "legalBasis": { "services": [{ id, name, purpose, basis, match }] } }
 *
 * The Legal Basis Tracking services of the organisation that owns the domain,
 * for the cookie banner: it fetches this on page load and lets those services
 * through, so a change reaches the banner within minutes even when config.js
 * couldn't be rewritten (legal-basis-sync.php). The same block config.js
 * carries, so it's public anyway, and it holds no visitor or customer data.
 *
 * Answered from a 5-minute cache per domain (Varnish and the browser keep it
 * too). When the platform can't be reached, the last good answer is served;
 * a domain no organisation owns gets an empty list.
 */
// Not _banner-config.php: that loads the login code, and this endpoint has no login
require_once __DIR__ . '/_banner-public.php';

const BANNER_LEGAL_BASIS_TTL = 300;       // seconds an answer is fresh
const BANNER_LEGAL_BASIS_STALE = 86400;   // how long a stale answer may stand in when the platform is down

/**
 * "shop.example.co.uk" → ["shop.example.co.uk", "example.co.uk"]: the domain, then its
 * parents. A parent like "co.uk" is never tried, so whoever registered such a suffix
 * couldn't hand their list to every site under it.
 */
function legalBasisCandidateDomains(string $domain): array
{
    $labels = explode('.', $domain);
    $out = [$domain];
    for ($i = 1; count($labels) - $i >= 2; $i++) {
        $parent = array_slice($labels, $i);
        if (count($parent) === 2 && in_array($parent[0], ['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'or', 'ne', 'go', 'gv', 'mil', 'nom', 'ltd', 'plc', 'sch'], true)) break;
        $out[] = implode('.', $parent);
    }
    return $out;
}

/** The organisation that has the domain, or one of its parents, in its domains; 0 when none does. */
function legalBasisOrganisationFor(mysqli $db, string $domain): int
{
    // Stored as add-domain.php writes them, or with www. as older rows have them
    $query = mysqli_prepare($db, 'SELECT org_id FROM organisation_domains WHERE domain = ? OR domain = ? LIMIT 1');
    foreach (legalBasisCandidateDomains($domain) as $candidate) {
        $plain = $candidate;
        $www = 'www.' . $candidate;
        mysqli_stmt_bind_param($query, 'ss', $plain, $www);
        mysqli_stmt_execute($query);
        $row = mysqli_fetch_assoc(mysqli_stmt_get_result($query));
        if ($row && (int) $row['org_id'] > 0) return (int) $row['org_id'];
    }
    return 0;
}

function legalBasisCachePath(string $domain): string
{
    return sys_get_temp_dir() . '/inta-banner-legal-basis/' . $domain . '.json';
}

/** Whether a cached answer written at $mtime may be served at $now without asking again. */
function legalBasisCacheFresh($mtime, int $now): bool
{
    return $mtime !== false && $now - (int) $mtime < BANNER_LEGAL_BASIS_TTL;
}

/** Only what the banner reads, whatever else the platform's block carries. */
function legalBasisForBanner(?array $legalBasis): array
{
    $services = [];
    foreach (($legalBasis['services'] ?? []) as $s) {
        if (!is_array($s) || empty($s['id']) || empty($s['basis']) || empty($s['match']) || !is_array($s['match'])) continue;
        $services[] = [
            'id' => (string) $s['id'],
            'name' => (string) ($s['name'] ?? $s['id']),
            'purpose' => (string) ($s['purpose'] ?? ''),
            'basis' => (string) $s['basis'],
            'match' => array_values(array_map('strval', $s['match'])),
        ];
    }
    // Regulation → purpose → legal basis, from the page's table: short ids only
    $purposes = [];
    foreach ((is_array($legalBasis['purposes'] ?? null) ? $legalBasis['purposes'] : []) as $framework => $row) {
        if (!is_string($framework) || !preg_match('/^[A-Z0-9]{2,10}$/', $framework) || !is_array($row)) continue;
        foreach ($row as $purpose => $basis) {
            if (is_string($purpose) && preg_match('/^[a-z]{2,30}$/', $purpose) && is_string($basis) && preg_match('/^[a-z_]{2,40}$/', $basis)) {
                $purposes[$framework][$purpose] = $basis;
            }
        }
    }
    return $purposes ? ['services' => $services, 'purposes' => $purposes] : ['services' => $services];
}

/**
 * Jurisdiction Configuration as the banner reads it: { mode: "auto" }, or "managed" with each
 * known regulation's { enabled, bannerType }. Anything else reads as auto, which keeps the
 * banner's own behaviour.
 */
function jurisdictionForBanner(?array $jurisdiction): array
{
    if (($jurisdiction['mode'] ?? '') !== 'managed' || !is_array($jurisdiction['frameworks'] ?? null)) return ['mode' => 'auto'];
    $frameworks = [];
    foreach ($jurisdiction['frameworks'] as $id => $f) {
        if (!is_string($id) || !preg_match('/^[A-Z0-9]{2,10}$/', $id) || !is_array($f)) continue;
        $type = $f['bannerType'] ?? 'auto';
        $frameworks[$id] = [
            'enabled' => ($f['enabled'] ?? false) === true,
            'bannerType' => in_array($type, ['auto', 'opt-in', 'opt-out', 'notice-only'], true) ? $type : 'auto',
        ];
    }
    return ['mode' => 'managed', 'frameworks' => (object) $frameworks];
}

function sendLegalBasis(int $status, string $json, int $maxAge): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Access-Control-Allow-Origin: *');
    header('Cache-Control: ' . ($maxAge > 0 ? "public, max-age=$maxAge, stale-while-revalidate=600" : 'no-store'));
    header('Vary: Origin');
    echo $json;
    exit;
}

/** A crash as JSON with its cause (server paths removed), instead of an empty 500. */
function legalBasisCrashReport(): void
{
    $e = error_get_last();
    if (!$e || !in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true) || headers_sent()) return;
    $message = preg_replace('#(/[^\s:\'"]+)+/#', '', (string) $e['message']);
    error_log('[banner-legal-basis] ' . $e['message'] . ' in ' . $e['file'] . ':' . $e['line']);
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    header('Access-Control-Allow-Origin: *');
    header('Cache-Control: no-store');
    echo json_encode(['error' => 'Server error', 'detail' => substr($message, 0, 300)]);
}

// Only when requested, not when the tests load the functions above.
if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    register_shutdown_function('legalBasisCrashReport');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
        header('Access-Control-Allow-Origin: *');
        header('Access-Control-Allow-Methods: GET, OPTIONS');
        header('Access-Control-Max-Age: 86400');
        http_response_code(204);
        exit;
    }
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') sendLegalBasis(405, '{"error":"Method not allowed"}', 0);

    $domain = normalizeBannerDomain($_GET['domain'] ?? '');
    if (!$domain) sendLegalBasis(400, '{"error":"Invalid domain"}', 0);

    $cache = legalBasisCachePath($domain);
    $mtime = @filemtime($cache);
    if (legalBasisCacheFresh($mtime, time())) {
        $cached = @file_get_contents($cache);
        if ($cached !== false) sendLegalBasis(200, $cached, BANNER_LEGAL_BASIS_TTL - (time() - (int) $mtime));
    }

    $json = null;
    // Which step failed, for the 503 (no credentials or paths in it)
    // Credentials live in db-config.php on the server (gitignored), never in this file
    $reason = 'no-db-config';
    $dbConfig = is_file(__DIR__ . '/db-config.php') ? require __DIR__ . '/db-config.php' : null;
    $db = null;
    if (is_array($dbConfig)) {
        $reason = 'db-connect';
        mysqli_report(MYSQLI_REPORT_OFF);
        $db = @mysqli_connect($dbConfig['host'] ?? '', $dbConfig['username'] ?? '', $dbConfig['password'] ?? '', $dbConfig['dbname'] ?? '');
    }
    if ($db) {
        $reason = 'platform';
        $organisationId = legalBasisOrganisationFor($db, $domain);
        // A domain no organisation has: nothing listed, and the banner decides the regulation itself
        $settings = $organisationId ? fetchBannerSettings($organisationId, $domain) : ['legalBasis' => ['services' => []], 'jurisdiction' => ['mode' => 'auto']];
        if ($settings !== null) {
            $json = json_encode([
                'legalBasis' => legalBasisForBanner($settings['legalBasis']),
                'jurisdiction' => jurisdictionForBanner($settings['jurisdiction']),
            ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        }
    }

    if ($json === null) {
        // The platform or the database is down: the last good answer, if it isn't too old.
        $cached = ($mtime !== false && time() - (int) $mtime < BANNER_LEGAL_BASIS_STALE) ? @file_get_contents($cache) : false;
        if ($cached !== false) sendLegalBasis(200, $cached, 60);
        sendLegalBasis(503, json_encode(['error' => 'Legal basis settings unavailable', 'reason' => $reason]), 0);
    }

    if (!is_dir(dirname($cache))) @mkdir(dirname($cache), 0700, true);
    $tmp = $cache . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, $json, LOCK_EX) !== false) @rename($tmp, $cache);
    sendLegalBasis(200, $json, BANNER_LEGAL_BASIS_TTL);
}
