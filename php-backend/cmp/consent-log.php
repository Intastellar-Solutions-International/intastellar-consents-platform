<?php
/**
 * GET /cmp/consent-log
 *
 * A domain's basic consent log, for the WordPress plugin and other
 * server-side callers. Two ways to authenticate:
 *
 * 1. Intastellar Accounts sign-in (the WordPress plugin):
 *      Authorization: Bearer <token>   verified by functions/Authentication.php
 *      X-User-Email: <email>           if the token has no email claim
 *      ?domain=example.com             required; the user must be a member of the
 *                                      organisation that owns it (requireOrganisationMember)
 * 2. A per-domain API key from Settings → API keys (analytics/settings/api-keys.php):
 *      X-Api-Key: inta_ck_…            (or Authorization: Bearer inta_ck_…)
 *    The key decides the domain; ?domain= is ignored.
 *
 * Query (optional):
 *   from, to   YYYY-MM-DD, UTC, inclusive. Default: the last 30 days.
 *   offset     default 0
 *   limit      1–500, default 50
 *   order      desc (default) | asc
 *   bots       1 to include records flagged as suspected bots (default: left out)
 *
 * Response 200:
 *   { domain, from, to, total, offset, limit, rows: [{
 *       timestamp: "2026-12-01T09:14:03Z", visitor: "<pseudonymous id>",
 *       choices: { necessary, functional, analytics, marketing },  // "accepted" | "declined" | "missing"
 *       method, regulation, country, region, language, page, bannerVersion
 *   }] }
 *
 * No CORS headers on purpose: the key must stay on the caller's server, not
 * in a browser.
 * DB credentials come from INTA_DB_HOST/USER/PASSWORD/NAME; needs the table from
 * php-backend/sql/2026-12-04-domain-api-keys.sql.
 */
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
ini_set('display_errors', 0);

function consentLogRespond(int $status, $body): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

/** The API key from X-Api-Key, or from a Bearer Authorization header. */
function consentLogApiKey(array $server): ?string
{
    $key = trim((string) ($server['HTTP_X_API_KEY'] ?? ''));
    if ($key === '') {
        $auth = (string) ($server['HTTP_AUTHORIZATION'] ?? $server['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
        if (preg_match('/^Bearer\s+(\S+)$/', trim($auth), $m)) $key = $m[1];
    }
    return preg_match('/^inta_ck_[0-9a-f]{40}$/', $key) ? $key : null;
}

/**
 * The date window from ?from=&to= (YYYY-MM-DD, inclusive). Missing or
 * malformed values fall back to the last 30 days; a window longer than a
 * year is cut to the year ending at "to".
 */
function consentLogWindow($from, $to, ?string $today = null): array
{
    $today = $today ?? gmdate('Y-m-d');
    $valid = function ($d) {
        return is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) && checkdate((int) substr($d, 5, 2), (int) substr($d, 8, 2), (int) substr($d, 0, 4));
    };
    $to = $valid($to) ? $to : $today;
    $daysBefore = function ($days) use ($to) {
        return (new DateTimeImmutable($to, new DateTimeZone('UTC')))->modify("-$days days")->format('Y-m-d');
    };
    $earliest = $daysBefore(365);
    $from = $valid($from) ? $from : $daysBefore(29);
    if ($from > $to) [$from, $to] = [$to, $from];
    if ($from < $earliest) $from = $earliest;
    return [$from, $to];
}

/**
 * Each category's choice from the stored consent: the banner's JSON array of
 * { type, checked }, where "all" sets every category. Same reading as
 * consentChoices() in src/Pages/UserConsents/auditLogFormat.js. Necessary is
 * always accepted.
 */
function consentLogChoices($consent): array
{
    // Stored type => name in the API ("statics" is how the banner spells analytics).
    $categories = ['necessary' => 'necessary', 'functional' => 'functional', 'statics' => 'analytics', 'marketing' => 'marketing'];
    $items = json_decode((string) $consent, true);
    $byType = [];
    if (is_array($items) && array_is_list($items)) {
        foreach ($items as $item) {
            if (!is_array($item)) continue;
            $checked = $item['checked'] ?? null;
            $state = ($checked === 'checked' || $checked === '1' || $checked === 1 || $checked === true) ? 'accepted' : 'declined';
            $type = strtolower((string) ($item['type'] ?? ''));
            if ($type === 'all') {
                foreach (array_keys($categories) as $t) $byType[$t] = $state;
            } elseif ($type !== '') {
                $byType[$type] = $state;
            }
        }
    }
    $choices = [];
    foreach ($categories as $stored => $name) {
        $choices[$name] = $stored === 'necessary' ? 'accepted' : ($byType[$stored] ?? 'missing');
    }
    return $choices;
}

/** One record as the API returns it: no referrer, no transfer or bot internals. */
function consentLogRow(array $row): array
{
    $blank = function ($v) {
        $v = trim((string) ($v ?? ''));
        return ($v === '' || $v === '-') ? null : $v;
    };
    $page = $blank($row['url'] ?? null);
    if ($page !== null) $page = preg_replace('/[?#].*$/', '', $page);
    return [
        'timestamp' => str_replace(' ', 'T', (string) $row['consents_timestamp']) . 'Z',
        'visitor' => (string) $row['uid'],
        'choices' => consentLogChoices($row['consent'] ?? null),
        'method' => $blank($row['consent_method'] ?? null),
        'regulation' => $blank($row['regulation_applied'] ?? null),
        'country' => $blank($row['country_code'] ?? null),
        'region' => $blank($row['region'] ?? null),
        'language' => $blank($row['language'] ?? null),
        'page' => $page,
        'bannerVersion' => $blank($row['banner_config_version'] ?? null),
        // { framework, purposes: { analytics: "legitimate_interest", … } }; null when not recorded
        'legalBasis' => !empty($row['legal_basis']) ? json_decode($row['legal_basis'], true) : null,
    ];
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') consentLogRespond(405, ['error' => 'Method not allowed']);

$apiKey = consentLogApiKey($_SERVER);

if (!$apiKey) {
    // Signed in with Intastellar Accounts: Authentication.php verifies the
    // token (and stops the request without one). The log is for ?domain=,
    // which must belong to an organisation the user is a member of.
    require __DIR__ . "/../functions/Authentication.php";
    require_once dirname(__DIR__) . '/analytics/settings/_banner-config.php';
    $requested = normalizeBannerDomain($_GET['domain'] ?? '');
    if (!$requested) consentLogRespond(400, ['error' => 'domain is required']);
}

// --- DB: prefer environment variables ---
$dbHost = getenv("INTA_DB_HOST") ?: "127.0.0.1";
$dbUser = getenv("INTA_DB_USER") ?: "";
$dbPass = getenv("INTA_DB_PASSWORD") ?: "";
$dbName = getenv("INTA_DB_NAME") ?: "";

$db = mysqli_connect($dbHost, $dbUser, $dbPass, $dbName);
if (!$db) consentLogRespond(500, ['error' => 'Database connection failed']);
mysqli_set_charset($db, 'utf8mb4');

if ($apiKey) {
    // The key must be active and its domain still in the organisation that created it.
    $hash = hash('sha256', $apiKey);
    $keyQuery = mysqli_prepare($db, 'SELECT k.id, k.domain, k.last_used_at FROM domain_api_keys k
        INNER JOIN organisation_domains od ON od.org_id = k.org_id AND od.domain = k.domain
        WHERE k.key_hash = ? AND k.revoked_at IS NULL LIMIT 1');
    mysqli_stmt_bind_param($keyQuery, 's', $hash);
    mysqli_stmt_execute($keyQuery);
    $key = mysqli_fetch_assoc(mysqli_stmt_get_result($keyQuery));
    if (!$key) consentLogRespond(401, ['error' => 'Invalid or revoked API key']);

    // last_used_at for the key list; written at most once a minute.
    if (!$key['last_used_at'] || strtotime($key['last_used_at'] . ' UTC') < time() - 60) {
        $touch = mysqli_prepare($db, 'UPDATE domain_api_keys SET last_used_at = UTC_TIMESTAMP() WHERE id = ?');
        mysqli_stmt_bind_param($touch, 'i', $key['id']);
        mysqli_stmt_execute($touch);
    }
    $domain = $key['domain'];
} else {
    $owner = mysqli_prepare($db, 'SELECT org_id, domain FROM organisation_domains WHERE domain = ? OR domain = ? LIMIT 1');
    $www = "www.$requested";
    mysqli_stmt_bind_param($owner, 'ss', $requested, $www);
    mysqli_stmt_execute($owner);
    $owned = mysqli_fetch_assoc(mysqli_stmt_get_result($owner));
    if (!$owned) consentLogRespond(404, ['error' => "$requested is not in Intastellar Consents"]);
    requireOrganisationMember((int) $owned['org_id']); // 401/403 unless the user is a member
    $domain = $owned['domain'];
}

[$from, $to] = consentLogWindow($_GET['from'] ?? null, $_GET['to'] ?? null);
$offset = max(0, (int) ($_GET['offset'] ?? 0));
$limit = max(1, min(500, (int) ($_GET['limit'] ?? 50)));
$dir = strtolower((string) ($_GET['order'] ?? '')) === 'asc' ? 'ASC' : 'DESC';

$columns = [];
$res = mysqli_query($db, "SHOW COLUMNS FROM user_consents_tracking");
while ($res && ($c = mysqli_fetch_assoc($res))) $columns[$c['Field']] = true;
$botSql = (!empty($columns['is_suspected_bot']) && ($_GET['bots'] ?? '') !== '1') ? ' AND is_suspected_bot = 0' : '';
$versionSql = !empty($columns['banner_config_version']) ? 'MIN(banner_config_version)' : 'NULL';
$legalBasisSql = !empty($columns['legal_basis']) ? 'MIN(legal_basis)' : 'NULL';

// collect.php writes one row per category for a single decision, so rows are
// grouped on (uid, timestamp, consent) like the dashboard's audit log.
$where = "WHERE domain = ? AND consents_timestamp >= ? AND consents_timestamp < DATE_ADD(?, INTERVAL 1 DAY)$botSql";
$group = 'GROUP BY uid, consents_timestamp, consent';

$count = mysqli_prepare($db, "SELECT COUNT(*) AS n FROM (SELECT 1 FROM user_consents_tracking $where $group) t");
mysqli_stmt_bind_param($count, 'sss', $domain, $from, $to);
mysqli_stmt_execute($count);
$total = (int) mysqli_fetch_assoc(mysqli_stmt_get_result($count))['n'];

$list = mysqli_prepare($db, "SELECT uid, consents_timestamp, consent, MIN(url) AS url, MIN(consent_method) AS consent_method,
        MIN(regulation_applied) AS regulation_applied, MIN(country_code) AS country_code, MIN(region) AS region,
        MIN(language) AS language, $versionSql AS banner_config_version, $legalBasisSql AS legal_basis
    FROM user_consents_tracking $where $group
    ORDER BY consents_timestamp $dir, uid $dir LIMIT ? OFFSET ?");
mysqli_stmt_bind_param($list, 'sssii', $domain, $from, $to, $limit, $offset);
mysqli_stmt_execute($list);
$rows = array_map('consentLogRow', mysqli_fetch_all(mysqli_stmt_get_result($list), MYSQLI_ASSOC));

consentLogRespond(200, [
    'domain' => $domain,
    'from' => $from,
    'to' => $to,
    'total' => $total,
    'offset' => $offset,
    'limit' => $limit,
    'rows' => $rows,
]);
