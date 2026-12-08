<?php
/**
 * Intastellar Shield: server-side check for plain PHP sites (PHP 7.0+,
 * no dependencies).
 *
 *   require __DIR__ . '/IntaShield.php';
 *
 *   if ($_SERVER['REQUEST_METHOD'] === 'POST') {
 *       $check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
 *       if (!$check['success']) {
 *           // Spam (or no token): don't send the mail / save the lead.
 *       }
 *   }
 *
 * verify() reads the token from $_POST['inta-shield-response'] unless one is
 * passed in, and returns the siteverify response as an array:
 *   success, challenge_ts, hostname, score, reasons, error-codes
 *
 * If the Shield service can't be reached, verify() lets the submission
 * through (success = true, error-codes = ['service-unavailable']) so an
 * outage on our side never costs a lead. Pass $failOpen = false to reject
 * instead.
 */
class IntaShield
{
    const VERIFY_URL = 'https://analytics.consentsmanagement.com/api/shield-siteverify';
    const FIELD = 'inta-shield-response';
    const TIMEOUT = 5;

    public static function verify($secret, $token = null, $failOpen = true)
    {
        if ($token === null) {
            $token = isset($_POST[self::FIELD]) ? (string) $_POST[self::FIELD] : '';
        }
        if ($token === '') {
            return self::result(false, array('missing-input-response'));
        }

        $body = http_build_query(array('secret' => (string) $secret, 'response' => $token));
        list($status, $raw) = self::post($body);

        $data = $raw !== null ? json_decode($raw, true) : null;
        if (!is_array($data) || $status >= 500 || $status === 0) {
            return self::result($failOpen, array('service-unavailable'));
        }
        if (empty($data['success'])) {
            $data['success'] = false;
        }
        return $data;
    }

    private static function post($body)
    {
        if (function_exists('curl_init')) {
            $ch = curl_init(self::VERIFY_URL);
            curl_setopt_array($ch, array(
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => $body,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CONNECTTIMEOUT => self::TIMEOUT,
                CURLOPT_TIMEOUT => self::TIMEOUT,
                CURLOPT_HTTPHEADER => array('Content-Type: application/x-www-form-urlencoded'),
            ));
            $raw = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            return array($status, $raw === false ? null : $raw);
        }

        $ctx = stream_context_create(array('http' => array(
            'method' => 'POST',
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => $body,
            'timeout' => self::TIMEOUT,
            'ignore_errors' => true,
        )));
        $raw = @file_get_contents(self::VERIFY_URL, false, $ctx);
        $status = 0;
        // PHP 8.5 deprecates the magic response-header variable; read it
        // dynamically on older versions so newer ones don't warn.
        if (function_exists('http_get_last_response_headers')) {
            $headers = http_get_last_response_headers();
        } else {
            $vars = get_defined_vars();
            $headers = isset($vars['http_response_header']) ? $vars['http_response_header'] : array();
        }
        if (isset($headers[0]) && preg_match('/\s(\d{3})\s/', $headers[0], $m)) {
            $status = (int) $m[1];
        }
        return array($status, $raw === false ? null : $raw);
    }

    private static function result($success, $codes)
    {
        return array('success' => $success, 'error-codes' => $codes, 'score' => null, 'reasons' => array());
    }
}
