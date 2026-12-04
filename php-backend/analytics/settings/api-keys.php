<?php
/**
 * POST /analytics/settings/api-keys
 *
 * Per-domain API keys for reading a site's consent log from outside the
 * dashboard (the WordPress plugin, via cmp/consent-log.php).
 *
 * Body (JSON):
 *   organisationId int     required
 *   action         string  "list" | "create" | "revoke" | "connect"
 *   domain         string  create: one of the organisation's domains
 *                          connect: the site's domain; the organisation is the one that owns it
 *   label          string  create: optional, e.g. "WordPress"
 *   id             int     revoke: the key's id
 *
 * Responses:
 *   list   → { keys: [{ id, domain, label, prefix, createdBy, createdAt, lastUsedAt }] }  (active keys only)
 *   create → { key: "inta_ck_…", id, domain, label, prefix, createdAt }  — the only time the key is returned
 *   revoke → { revoked: id }
 *   connect → same as create. Used by the WordPress plugin right after the admin signs
 *             in with Intastellar Accounts: it sends that user's token and its own
 *             domain instead of an organisationId, stores the key and drops the token.
 *
 * DB credentials come from INTA_DB_HOST/USER/PASSWORD/NAME; needs the table from
 * php-backend/sql/2026-12-04-domain-api-keys.sql.
 *
 * Never turn display_errors on here: a PHP warning printed before the JSON
 * makes the response unreadable for the dashboard.
 */
ini_set('display_errors', '0');
require_once __DIR__ . '/_banner-config.php';

const API_KEY_PREFIX = 'inta_ck_';
const MAX_KEYS_PER_DOMAIN = 10;

/** A new key: the prefix and 40 random hex characters (160 bits). */
function generateApiKey(): string
{
    return API_KEY_PREFIX . bin2hex(random_bytes(20));
}

/** What the table stores and lookups compare: the SHA-256 of the whole key. */
function apiKeyHash(string $key): string
{
    return hash('sha256', $key);
}

/** The visible start of a key, enough to tell keys apart in a list. */
function apiKeyDisplayPrefix(string $key): string
{
    return substr($key, 0, 14);
}

sendBannerCors();
require __DIR__ . "/../../functions/Authentication.php"; // after CORS, so the preflight isn't refused

$body = json_decode(file_get_contents('php://input'), true);
$action = (string) ($body['action'] ?? '');

$dbHost = getenv("INTA_DB_HOST") ?: "127.0.0.1";
$dbUser = getenv("INTA_DB_USER") ?: "";
$dbPass = getenv("INTA_DB_PASSWORD") ?: "";
$dbName = getenv("INTA_DB_NAME") ?: "";
$db = mysqli_connect($dbHost, $dbUser, $dbPass, $dbName);
if (!$db) respond(500, ['error' => 'Could not reach the database']);
mysqli_set_charset($db, 'utf8mb4');

if ($action === 'connect') {
    // The organisation that owns the domain; the membership check below decides
    // whether this user may create a key for it.
    $wanted = normalizeBannerDomain($body['domain'] ?? '');
    if (!$wanted) respond(400, ['error' => 'Invalid domain']);
    $owner = mysqli_prepare($db, 'SELECT org_id, domain FROM organisation_domains WHERE domain = ? OR domain = ? LIMIT 1');
    $www = "www.$wanted";
    mysqli_stmt_bind_param($owner, 'ss', $wanted, $www);
    mysqli_stmt_execute($owner);
    $owned = mysqli_fetch_assoc(mysqli_stmt_get_result($owner));
    if (!$owned) respond(404, ['error' => "$wanted is not added to any organisation in Intastellar Consents yet"]);
    $body['organisationId'] = (int) $owned['org_id'];
    $body['domain'] = $owned['domain'];
    $action = 'create';
}

$organisationId = (int) ($body['organisationId'] ?? 0);
$email = requireOrganisationMember($organisationId);

if ($action === 'list') {
    $query = mysqli_prepare($db, 'SELECT id, domain, label, key_prefix, created_by, created_at, last_used_at
        FROM domain_api_keys WHERE org_id = ? AND revoked_at IS NULL ORDER BY created_at DESC');
    mysqli_stmt_bind_param($query, 'i', $organisationId);
    mysqli_stmt_execute($query);
    $keys = [];
    foreach (mysqli_fetch_all(mysqli_stmt_get_result($query), MYSQLI_ASSOC) as $row) {
        $keys[] = [
            'id' => (int) $row['id'],
            'domain' => $row['domain'],
            'label' => $row['label'],
            'prefix' => $row['key_prefix'],
            'createdBy' => $row['created_by'],
            'createdAt' => $row['created_at'],
            'lastUsedAt' => $row['last_used_at'],
        ];
    }
    respond(200, ['keys' => $keys]);
}

if ($action === 'create') {
    $wanted = normalizeBannerDomain($body['domain'] ?? '');
    if (!$wanted) respond(400, ['error' => 'Choose one of your domains']);

    // The key is for the domain exactly as the organisation has it, since
    // consent records are stored under that name.
    $owned = mysqli_prepare($db, 'SELECT DISTINCT domain FROM organisation_domains WHERE org_id = ?');
    mysqli_stmt_bind_param($owned, 'i', $organisationId);
    mysqli_stmt_execute($owned);
    $domain = null;
    foreach (mysqli_fetch_all(mysqli_stmt_get_result($owned), MYSQLI_ASSOC) as $row) {
        if (normalizeBannerDomain($row['domain']) === $wanted) { $domain = $row['domain']; break; }
    }
    if ($domain === null) respond(403, ['error' => 'That domain is not in this organisation']);

    $count = mysqli_prepare($db, 'SELECT COUNT(*) AS n FROM domain_api_keys WHERE org_id = ? AND domain = ? AND revoked_at IS NULL');
    mysqli_stmt_bind_param($count, 'is', $organisationId, $domain);
    mysqli_stmt_execute($count);
    if ((int) mysqli_fetch_assoc(mysqli_stmt_get_result($count))['n'] >= MAX_KEYS_PER_DOMAIN) {
        respond(409, ['error' => 'This domain already has ' . MAX_KEYS_PER_DOMAIN . ' keys. Revoke one first.']);
    }

    $label = mb_substr(trim((string) ($body['label'] ?? '')), 0, 80) ?: null;
    $key = generateApiKey();
    $hash = apiKeyHash($key);
    $prefix = apiKeyDisplayPrefix($key);
    $insert = mysqli_prepare($db, 'INSERT INTO domain_api_keys (org_id, domain, label, key_prefix, key_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())');
    mysqli_stmt_bind_param($insert, 'isssss', $organisationId, $domain, $label, $prefix, $hash, $email);
    if (!mysqli_stmt_execute($insert)) respond(500, ['error' => 'Could not create the key']);

    respond(201, [
        'key' => $key,
        'id' => (int) mysqli_insert_id($db),
        'domain' => $domain,
        'label' => $label,
        'prefix' => $prefix,
        'createdAt' => gmdate('Y-m-d H:i:s'),
    ]);
}

if ($action === 'revoke') {
    $id = (int) ($body['id'] ?? 0);
    $revoke = mysqli_prepare($db, 'UPDATE domain_api_keys SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND org_id = ? AND revoked_at IS NULL');
    mysqli_stmt_bind_param($revoke, 'ii', $id, $organisationId);
    mysqli_stmt_execute($revoke);
    if (mysqli_stmt_affected_rows($revoke) !== 1) respond(404, ['error' => 'Key not found']);
    respond(200, ['revoked' => $id]);
}

respond(400, ['error' => 'Unknown action']);
