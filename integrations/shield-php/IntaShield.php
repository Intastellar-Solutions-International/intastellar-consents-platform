<?php
/**
 * Intastellar Shield: server-side check for plain PHP sites (PHP 7.0+,
 * no dependencies).
 *
 *   require __DIR__ . '/IntaShield.php';
 *
 *   if ($_SERVER['REQUEST_METHOD'] === 'POST') {
 *       $check = IntaShield::verify(getenv('INTA_SHIELD_SECRET'));
 *       if (!$check['success'] && $check['verdict'] !== 'review') {
 *           // Spam (or no token): don't send the mail / save the lead.
 *       }
 *       // verdict 'review': the checks weren't sure. Send it marked, for
 *       // example with "[Unsure]" in the subject, rather than lose it.
 *   }
 *
 * verify() reads the token from $_POST['inta-shield-response'] unless one is
 * passed in, and returns the siteverify response as an array:
 *   success, challenge_ts, hostname, score, reasons, verdict, error-codes
 * verdict is 'pass', 'review' (unsure) or 'block'.
 *
 * It also sends the form's fields ($_POST, without the Shield fields and
 * anything that looks like a password or card number) so the text is
 * checked for spam too: sales pitches, the sender advertising their own
 * site, fake phone numbers, lots of links. Intastellar checks them in memory
 * and doesn't store them. Pass $fields to send something else, or array()
 * to skip the content check.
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
    const SKIP_FIELD = '/^inta[-_]shield|pass(word)?|pwd|card|cc[-_]?num|cvc|cvv|iban|csrf|token|nonce/i';

    public static function verify($secret, $token = null, $failOpen = true, $fields = null)
    {
        if ($token === null) {
            $token = isset($_POST[self::FIELD]) ? (string) $_POST[self::FIELD] : '';
        }
        if ($token === '') {
            return self::result(false, array('missing-input-response'));
        }

        if ($fields === null) {
            $fields = $_POST;
        }
        $request = array('secret' => (string) $secret, 'response' => $token, 'fields' => (object) self::contentFields($fields));
        // Invalid UTF-8 in a field would make json_encode fail (and the
        // check with it); substitute it, or drop the fields on PHP < 7.2.
        $flags = defined('JSON_INVALID_UTF8_SUBSTITUTE') ? JSON_INVALID_UTF8_SUBSTITUTE : 0;
        $body = json_encode($request, $flags);
        if ($body === false) {
            unset($request['fields']);
            $body = json_encode($request);
        }
        list($status, $raw) = self::post($body);

        $data = $raw !== null ? json_decode($raw, true) : null;
        if (!is_array($data) || $status >= 500 || $status === 0) {
            return self::result($failOpen, array('service-unavailable'));
        }
        if (empty($data['success'])) {
            $data['success'] = false;
        }
        if (!isset($data['verdict'])) {
            $data['verdict'] = $data['success'] ? 'pass' : 'block';
        }
        return $data;
    }

    /** Text fields only, nothing sensitive. */
    private static function contentFields($fields)
    {
        $out = array();
        foreach ((array) $fields as $name => $value) {
            if (preg_match(self::SKIP_FIELD, (string) $name)) {
                continue;
            }
            if (is_array($value)) {
                $value = array_values(array_filter($value, 'is_scalar'));
            } elseif (!is_scalar($value)) {
                continue;
            }
            $out[(string) $name] = $value;
        }
        return $out;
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
                CURLOPT_HTTPHEADER => array('Content-Type: application/json'),
            ));
            $raw = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            // A no-op since PHP 8.0 and deprecated in 8.5 (the notice would print on the page).
            if (PHP_VERSION_ID < 80000) {
                curl_close($ch);
            }
            return array($status, $raw === false ? null : $raw);
        }

        $ctx = stream_context_create(array('http' => array(
            'method' => 'POST',
            'header' => "Content-Type: application/json\r\n",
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
        return array('success' => $success, 'verdict' => $success ? 'pass' : 'block', 'error-codes' => $codes, 'score' => null, 'reasons' => array());
    }
}
