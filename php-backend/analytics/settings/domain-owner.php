<?php
/**
 * POST /analytics/settings/domain-owner  { "domain": "asasoftware.aero" }
 *   → { "domain": "asasoftware.aero", "organisationId": 7 }
 *
 * Which organisation owns a domain in organisation_domains, for Intastellar Solutions
 * (organisation 1) setting up a client's Legal Basis Tracking on its behalf
 * (api/legal-basis.js ?client=). Only its signed-in members get an answer: the platform
 * passes on their own Authorization and X-User-Email, and the accounts service confirms them.
 * POST, and never cached, so Varnish can't hand one person's answer to another.
 */
require_once __DIR__ . '/_banner-public.php';
// For legalBasisOrganisationFor(): that file only runs its own request when called directly
require_once __DIR__ . '/banner-legal-basis.php';

function sendOwner(int $status, array $body): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: private, no-store');
    echo json_encode($body);
    exit;
}

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') sendOwner(405, ['error' => 'Method not allowed']);

    $authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!$authorization && function_exists('apache_request_headers')) {
        $headers = array_change_key_case(apache_request_headers(), CASE_LOWER);
        $authorization = $headers['authorization'] ?? '';
    }
    if (!platformAdminEmail($authorization, trim($_SERVER['HTTP_X_USER_EMAIL'] ?? ''))) sendOwner(403, ['error' => 'Only Intastellar Solutions can look up a domain\'s organisation']);

    $body = json_decode((string) file_get_contents('php://input'), true);
    $domain = normalizeBannerDomain(is_array($body) ? ($body['domain'] ?? '') : '');
    if (!$domain) sendOwner(400, ['error' => 'Invalid domain']);

    $db = bannerDb();
    if (!$db) sendOwner(503, ['error' => 'The domain database couldn\'t be reached', 'reason' => is_file(__DIR__ . '/db-config.php') ? 'db-connect' : 'no-db-config']);
    $organisationId = legalBasisOrganisationFor($db, $domain);
    if (!$organisationId) sendOwner(404, ['error' => "$domain isn't registered to any organisation"]);
    sendOwner(200, ['domain' => $domain, 'organisationId' => $organisationId]);
}
