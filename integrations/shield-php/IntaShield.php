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
 *
 * Protected contacts: email addresses and phone numbers that people see and
 * address scrapers don't. Wrap the page once:
 *
 *   ob_start(function ($html) {
 *       return IntaShield::protectPage($html, getenv('INTA_SHIELD_SECRET'));
 *   });
 *
 * protectPage() replaces mailto: and tel: links and email addresses written
 * in the text with sealed versions the Shield script shows to visitors.
 * IntaShield::contact($secret, 'info@example.com') prints a single one.
 * Each address is sealed once by Intastellar and cached in a file (in the
 * system temp folder, or $options['cacheDir']); after that a page costs no
 * request. If sealing fails, the address is left as it was.
 */
class IntaShield
{
    const VERIFY_URL = 'https://analytics.consentsmanagement.com/api/shield-siteverify';
    const SEAL_URL = 'https://analytics.consentsmanagement.com/api/shield-seal';
    const SCRIPT_URL = 'https://shield.cdn.intastellar.eu/shield';
    const EMAIL_PATTERN = '[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}';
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

    // ── Protected contacts ──────────────────────────────────────────────

    /**
     * The sealed form of each contact, as array(value => array('type', 'value',
     * 'sealed', 'siteKey')), from the cache or one request to Intastellar.
     * Contacts that couldn't be sealed are left out.
     */
    public static function seal($secret, array $contacts, array $options = array())
    {
        $file = self::cacheFile($secret, $options);
        $cache = self::readCache($file);
        $missing = array();
        foreach ($contacts as $value) {
            $value = (string) $value;
            if ($value !== '' && !isset($cache[$value])) {
                $missing[$value] = true;
            }
        }
        if ($missing) {
            $values = array_keys($missing);
            $changed = false;
            foreach (array_chunk($values, 200) as $chunk) {
                $body = json_encode(array('secret' => (string) $secret, 'contacts' => $chunk));
                list($status, $raw) = self::post($body, self::SEAL_URL);
                $data = $raw !== null ? json_decode($raw, true) : null;
                if ($status !== 200 || !is_array($data) || !isset($data['contacts']) || !is_array($data['contacts'])) {
                    break;
                }
                foreach ($chunk as $i => $value) {
                    $c = isset($data['contacts'][$i]) ? $data['contacts'][$i] : null;
                    if (is_array($c) && isset($c['sealed'])) {
                        $cache[$value] = array('type' => $c['type'], 'value' => $c['value'], 'sealed' => $c['sealed'], 'siteKey' => $data['siteKey']);
                        $changed = true;
                    }
                }
            }
            if ($changed) {
                self::writeCache($file, $cache);
            }
        }
        $out = array();
        foreach ($contacts as $value) {
            if (isset($cache[(string) $value])) {
                $out[(string) $value] = $cache[(string) $value];
            }
        }
        return $out;
    }

    /**
     * HTML for one protected contact: a link that shows the address to
     * visitors. $text is the link text to keep ("Email us"); without it the
     * link shows the address once revealed, and $options['emailText'] /
     * ['phoneText'] until then. If sealing fails, a plain link.
     */
    public static function contact($secret, $value, $text = null, array $options = array())
    {
        $value = preg_replace('/^(mailto|tel):/i', '', trim((string) $value));
        $sealed = self::seal($secret, array($value), $options);
        $isEmail = strpos($value, '@') !== false;
        if (!isset($sealed[$value])) {
            $href = $isEmail ? 'mailto:' . $value : 'tel:' . preg_replace('/[^\d+]/', '', $value);
            return '<a href="' . self::h($href) . '">' . self::h($text !== null ? $text : $value) . '</a>';
        }
        $c = $sealed[$value];
        $label = $text !== null ? $text : self::placeholder($c['type'], $options);
        return '<a class="inta-shield-contact" href="#" data-sitekey="' . self::h($c['siteKey']) . '" data-contact="' . self::h($c['sealed']) . '"'
            . ($text !== null ? ' data-text="keep"' : '') . '>' . self::h($label) . '</a>';
    }

    /**
     * The "Protected by Intastellar Shield" badge, for wherever the page
     * should say so: under the contact details in a footer, for example. The
     * Shield script (on the page already when it has a form or a protected
     * contact) draws it in the surrounding text colour.
     */
    public static function badge()
    {
        return '<div class="inta-shield-badge"></div>';
    }

    /**
     * The page with every mailto: and tel: link, and every email address in
     * its text, replaced by a protected contact; adds the Shield script when
     * the page doesn't load it yet. Addresses in <script>, <style>,
     * <textarea>, <head> and attributes other than href are left alone.
     * $options: cacheDir, emailText, phoneText, script (false: don't add it),
     * badge ('footer': add the badge at the end of the page's last <footer>,
     * or before </body> without one, when the page has protected contacts
     * and no badge yet).
     */
    public static function protectPage($html, $secret, array $options = array())
    {
        $html = (string) $html;
        if ($html === '' || stripos($html, '<html') === false && stripos($html, '<body') === false) {
            return $html;
        }
        $html = self::protectSchema($html);
        // What to seal: link targets, and addresses in the text.
        $links = '/<a\b([^>]*?)\bhref\s*=\s*(["\'])(mailto|tel):([^"\'?]+)(?:\?[^"\']*)?\2([^>]*)>(.*?)<\/a>/is';
        $values = array();
        if (preg_match_all($links, $html, $m)) {
            foreach ($m[4] as $v) {
                $values[] = trim(rawurldecode($v));
            }
        }
        $parts = self::textParts($html);
        foreach ($parts as $part) {
            if ($part[1] && preg_match_all('/' . self::EMAIL_PATTERN . '/', $part[0], $em)) {
                $values = array_merge($values, $em[0]);
            }
        }
        $values = array_values(array_unique($values));
        if (!$values) {
            return $html;
        }
        $sealed = self::seal($secret, $values, $options);
        if (!$sealed) {
            return $html;
        }

        // Links first, then the text between tags (where those links now sit as placeholders).
        $html = preg_replace_callback($links, function ($l) use ($sealed, $options) {
            $value = trim(rawurldecode($l[4]));
            if (!isset($sealed[$value])) {
                return $l[0];
            }
            $c = $sealed[$value];
            $inner = $l[6];
            $plain = trim(html_entity_decode(strip_tags($inner), ENT_QUOTES, 'UTF-8'));
            $digits = preg_replace('/[^\d+]/', '', $plain);
            $showsAddress = $plain === '' || stripos($plain, $value) !== false
                || ($c['type'] === 'phone' && $digits !== '' && $digits === preg_replace('/[^\d+]/', '', $value));
            $attrs = $l[1] . $l[5];
            if (preg_match('/\bclass\s*=\s*(["\'])(.*?)\1/is', $attrs)) {
                $attrs = preg_replace('/\bclass\s*=\s*(["\'])(.*?)\1/is', 'class=$1$2 inta-shield-contact$1', $attrs, 1);
            } else {
                $attrs .= ' class="inta-shield-contact"';
            }
            $tag = '<a ' . trim(preg_replace('/\s+/', ' ', $attrs)) . ' href="#" data-sitekey="' . IntaShield::h($c['siteKey']) . '" data-contact="' . IntaShield::h($c['sealed']) . '"'
                . ($showsAddress ? '' : ' data-text="keep"') . '>';
            return $tag . ($showsAddress ? IntaShield::h(IntaShield::placeholder($c['type'], $options)) : $inner) . '</a>';
        }, $html);

        $out = '';
        foreach (self::textParts($html) as $part) {
            if (!$part[1]) {
                $out .= $part[0];
                continue;
            }
            $out .= preg_replace_callback('/' . self::EMAIL_PATTERN . '/', function ($e) use ($sealed, $options) {
                if (!isset($sealed[$e[0]])) {
                    return $e[0];
                }
                $c = $sealed[$e[0]];
                return '<a class="inta-shield-contact" href="#" data-sitekey="' . IntaShield::h($c['siteKey']) . '" data-contact="'
                    . IntaShield::h($c['sealed']) . '">' . IntaShield::h(IntaShield::placeholder($c['type'], $options)) . '</a>';
            }, $part[0]);
        }
        $html = $out;

        $protected = strpos($html, 'inta-shield-contact') !== false;
        if ($protected && isset($options['badge']) && $options['badge'] === 'footer' && strpos($html, 'inta-shield-badge') === false) {
            $pos = strripos($html, '</footer>');
            if ($pos === false) {
                $pos = strripos($html, '</body>');
            }
            $html = $pos === false ? $html . self::badge() : substr($html, 0, $pos) . self::badge() . substr($html, $pos);
        }

        $addScript = !isset($options['script']) || $options['script'] !== false;
        if ($addScript && $protected && strpos($html, self::SCRIPT_URL) === false) {
            $tag = '<script src="' . self::SCRIPT_URL . '" async defer></script>';
            $pos = strripos($html, '</body>');
            $html = $pos === false ? $html . $tag : substr($html, 0, $pos) . $tag . substr($html, $pos);
        }
        return $html;
    }

    /**
     * Email addresses in schema markup (<script type="application/ld+json">)
     * with their @ written as the JSON escape \u0040: the same address to
     * anything that reads the JSON (search engines), but no longer a
     * name@domain that scrapers searching the HTML pick up. Needs no request.
     */
    public static function protectSchema($html)
    {
        return preg_replace_callback('/(<script\b[^>]*\btype\s*=\s*["\']?application\/ld\+json["\']?[^>]*>)(.*?)(<\/script>)/is', function ($s) {
            $json = preg_replace_callback('/' . IntaShield::EMAIL_PATTERN . '/', function ($e) {
                return str_replace('@', '\\u0040', $e[0]);
            }, $s[2]);
            return $s[1] . $json . $s[3];
        }, (string) $html);
    }

    /** @internal */
    public static function placeholder($type, array $options)
    {
        if ($type === 'email') {
            return isset($options['emailText']) ? $options['emailText'] : 'Show email address';
        }
        return isset($options['phoneText']) ? $options['phoneText'] : 'Show phone number';
    }

    /** @internal */
    public static function h($s)
    {
        return htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
    }

    /**
     * The page cut into array(text, isVisibleText) pieces: tags, and what's
     * inside <head>, <script>, <style>, <textarea> and links (which keep
     * their own text) count as not text.
     */
    private static function textParts($html)
    {
        $pieces = preg_split('/(<!--.*?-->|<[^>]*>)/s', $html, -1, PREG_SPLIT_DELIM_CAPTURE);
        $out = array();
        $skip = null;
        $inLink = 0;
        foreach ($pieces as $i => $piece) {
            if ($i % 2 === 1) {
                if ($skip === null && preg_match('/^<(head|script|style|textarea|title|noscript)\b/i', $piece, $t)) {
                    $skip = strtolower($t[1]);
                } elseif ($skip !== null && preg_match('/^<\/' . $skip . '\s*>/i', $piece)) {
                    $skip = null;
                } elseif (preg_match('/^<a\b/i', $piece)) {
                    $inLink++;
                } elseif (preg_match('/^<\/a\s*>/i', $piece) && $inLink > 0) {
                    $inLink--;
                }
                $out[] = array($piece, false);
            } else {
                $out[] = array($piece, $skip === null && $inLink === 0);
            }
        }
        return $out;
    }

    private static function cacheFile($secret, array $options)
    {
        $dir = isset($options['cacheDir']) ? $options['cacheDir'] : sys_get_temp_dir();
        return rtrim($dir, '/\\') . '/inta-shield-contacts-' . substr(hash('sha256', 'inta-shield|' . $secret), 0, 16) . '.json';
    }

    private static function readCache($file)
    {
        $raw = is_file($file) ? @file_get_contents($file) : false;
        $data = $raw ? json_decode($raw, true) : null;
        return is_array($data) ? $data : array();
    }

    private static function writeCache($file, array $cache)
    {
        $tmp = $file . '.' . uniqid('', true) . '.tmp';
        if (@file_put_contents($tmp, json_encode($cache), LOCK_EX) !== false) {
            @chmod($tmp, 0600);
            @rename($tmp, $file);
        }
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

    private static function post($body, $url = self::VERIFY_URL)
    {
        if (function_exists('curl_init')) {
            $ch = curl_init($url);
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
        $raw = @file_get_contents($url, false, $ctx);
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
