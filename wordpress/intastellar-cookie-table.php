<?php
/**
 * Plugin Name:  Intastellar Cookie Table
 * Plugin URI:   https://intastellar.eu
 * Description:  Shortcode [intastellar_cookie_table domain="example.com"] — renders a live cookie disclosure table for any domain, powered by the Intastellar Cookie Consents scanner. With an API key (Settings → Intastellar Consents) it also shows your site's consent log in the admin.
 * Version:      1.1.0
 * Author:       Intastellar Solutions
 * Author URI:   https://intastellar.eu
 * License:      MIT
 */

if ( ! defined( 'ABSPATH' ) ) exit;

// ── Shortcode ────────────────────────────────────────────────────────────────

function ics_cookie_table_shortcode( $atts ) {
    $atts = shortcode_atts( [
        'domain' => '',
    ], $atts, 'intastellar_cookie_table' );

    $domain = sanitize_text_field( trim( $atts['domain'] ) );
    $domain = preg_replace( '#^https?://#', '', $domain );
    $domain = strtolower( explode( '/', $domain )[0] );

    if ( ! $domain ) {
        return '<!-- intastellar_cookie_table: domain attribute is required -->';
    }

    $data = ics_fetch_cookie_data( $domain );

    if ( is_wp_error( $data ) || empty( $data['categories'] ) ) {
        return '<p class="ics-error">Cookie data for <strong>' . esc_html( $domain ) . '</strong> could not be loaded.</p>';
    }

    return ics_render_table( $data );
}
add_shortcode( 'intastellar_cookie_table', 'ics_cookie_table_shortcode' );

// ── Data fetching with transient cache ──────────────────────────────────────

function ics_fetch_cookie_data( $domain ) {
    $key      = 'ics_ct_' . md5( $domain );
    $cached   = get_transient( $key );
    if ( $cached !== false ) return $cached;

    $response = wp_remote_get(
        'https://www.intastellarconsents.com/api/cookie-banner?domain=' . urlencode( $domain ),
        [ 'timeout' => 20, 'sslverify' => true ]
    );

    if ( is_wp_error( $response ) ) return $response;

    $code = wp_remote_retrieve_response_code( $response );
    if ( $code !== 200 ) {
        return new WP_Error( 'ics_api_error', "API returned HTTP $code" );
    }

    $data = json_decode( wp_remote_retrieve_body( $response ), true );
    if ( ! $data ) return new WP_Error( 'ics_parse_error', 'Could not parse API response' );

    // Cache for 2 hours — matches the scan cadence
    set_transient( $key, $data, 2 * HOUR_IN_SECONDS );

    return $data;
}

// Allows clearing the cache from a plugin/theme (e.g. after a new scan)
function ics_clear_cookie_cache( $domain ) {
    delete_transient( 'ics_ct_' . md5( $domain ) );
}

// ── Rendering ────────────────────────────────────────────────────────────────

function ics_render_table( $data ) {
    $categories = $data['categories'] ?? [];
    $scanned_at = isset( $data['scanned_at'] )
        ? date_i18n( get_option( 'date_format' ), strtotime( $data['scanned_at'] ) )
        : null;

    $category_meta = [
        'necessary'  => [ 'label' => __( 'Necessary',  'ics' ), 'desc' => __( 'Essential for the website to function. Cannot be disabled.',                                  'ics' ) ],
        'analytics'  => [ 'label' => __( 'Analytics',  'ics' ), 'desc' => __( 'Help us understand how visitors interact with the website.',                                  'ics' ) ],
        'marketing'  => [ 'label' => __( 'Marketing',  'ics' ), 'desc' => __( 'Used to track visitors across websites to display relevant advertisements.',                  'ics' ) ],
        'functional' => [ 'label' => __( 'Functional', 'ics' ), 'desc' => __( 'Enable enhanced functionality and personalisation, such as embedded content.',                'ics' ) ],
        'security'   => [ 'label' => __( 'Security',   'ics' ), 'desc' => __( 'Protect the website and its users against fraudulent activities and security breaches.',      'ics' ) ],
        'unclassified' => [ 'label' => __( 'Unclassified', 'ics' ), 'desc' => __( 'Detected but not yet automatically classified into a category.',                          'ics' ) ],
    ];

    ob_start();
    ?>
    <div class="ics-cookie-table" data-domain="<?php echo esc_attr( $data['domain'] ?? '' ); ?>">

        <?php foreach ( $category_meta as $key => $meta ) :
            $cookies = $categories[ $key ]['cookies'] ?? [];
            if ( empty( $cookies ) ) continue;
        ?>
        <div class="ics-category">
            <div class="ics-category__header">
                <span class="ics-category__badge ics-category__badge--<?php echo esc_attr( $key ); ?>">
                    <?php echo esc_html( $meta['label'] ); ?>
                </span>
                <p class="ics-category__desc"><?php echo esc_html( $meta['desc'] ); ?></p>
            </div>

            <table class="ics-table">
                <thead>
                    <tr>
                        <th><?php esc_html_e( 'Cookie', 'ics' ); ?></th>
                        <th><?php esc_html_e( 'Provider', 'ics' ); ?></th>
                        <th><?php esc_html_e( 'Purpose', 'ics' ); ?></th>
                        <th><?php esc_html_e( 'Expiry', 'ics' ); ?></th>
                    </tr>
                </thead>
                <tbody>
                    <?php foreach ( $cookies as $cookie ) : ?>
                    <tr>
                        <td><code class="ics-cookie-name"><?php echo esc_html( $cookie['name'] ); ?></code></td>
                        <td><?php echo esc_html( $cookie['provider'] ?? '—' ); ?></td>
                        <td><?php echo esc_html( $cookie['description'] ?? '—' ); ?></td>
                        <td><?php echo esc_html( ics_format_expiry( $cookie ) ); ?></td>
                    </tr>
                    <?php endforeach; ?>
                </tbody>
            </table>
        </div>
        <?php endforeach; ?>

        <?php if ( $scanned_at ) : ?>
        <p class="ics-footer">
            <?php printf(
                /* translators: %s = date */
                esc_html__( 'Last scanned: %s', 'ics' ),
                esc_html( $scanned_at )
            ); ?>
        </p>
        <?php endif; ?>

        <a class="ics-brand" href="https://intastellar.eu" target="_blank" rel="noopener noreferrer">
            <img src="https://www.intastellar-consents.com/assets/icons/intastellar-logo-black.svg" alt="Intastellar Solutions, International" loading="lazy">
        </a>

    </div>
    <?php
    return ob_get_clean();
}

function ics_format_expiry( $cookie ) {
    if ( ! empty( $cookie['session'] ) ) return __( 'Session', 'ics' );

    $expires = $cookie['expires'] ?? null;
    if ( $expires === null || $expires === -1 ) return '—';

    // Puppeteer returns a Unix timestamp in seconds
    if ( is_numeric( $expires ) && $expires > 1000000 ) {
        $diff_days = round( ( $expires - time() ) / DAY_IN_SECONDS );
        if ( $diff_days <= 0 )  return __( 'Session', 'ics' );
        if ( $diff_days === 1 ) return __( '1 day', 'ics' );
        if ( $diff_days < 365 ) return sprintf( __( '%d days', 'ics' ), $diff_days );
        $years = round( $diff_days / 365, 1 );
        return sprintf( __( '%s year(s)', 'ics' ), $years );
    }

    return (string) $expires;
}

// ── Styles ───────────────────────────────────────────────────────────────────

function ics_enqueue_styles() {
    wp_register_style( 'ics-cookie-table', false );
    wp_enqueue_style( 'ics-cookie-table' );
    wp_add_inline_style( 'ics-cookie-table', ics_inline_css() );
}
add_action( 'wp_enqueue_scripts', 'ics_enqueue_styles' );

function ics_inline_css() {
    return '
.ics-cookie-table { font-family: inherit; color: inherit; }
.ics-category { margin-bottom: 2em; }
.ics-category__header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
.ics-category__badge {
    display: inline-flex; align-items: center;
    padding: 3px 10px; border-radius: 5px;
    font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: .05em;
    white-space: nowrap;
}
.ics-category__badge--necessary  { background: #d4edda; color: #155724; }
.ics-category__badge--analytics  { background: #cce5ff; color: #004085; }
.ics-category__badge--marketing  { background: #f8d7da; color: #721c24; }
.ics-category__badge--functional { background: #fff3cd; color: #856404; }
.ics-category__badge--security   { background: #e2d9f3; color: #4a235a; }
.ics-category__badge--unclassified { background: #e5e7eb; color: #374151; }
.ics-category__desc { margin: 0; font-size: 0.875rem; color: #666; }
.ics-table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.ics-table th {
    text-align: left; padding: 8px 12px;
    background: #f8f9fa; border-bottom: 2px solid #dee2e6;
    font-weight: 600; white-space: nowrap;
}
.ics-table td { padding: 8px 12px; border-bottom: 1px solid #f0f0f0; vertical-align: top; }
.ics-table tr:last-child td { border-bottom: none; }
.ics-cookie-name {
    background: #f0f0f0; padding: 2px 6px; border-radius: 3px;
    font-size: 0.8em; word-break: break-all;
}
.ics-footer { font-size: 0.75rem; color: #999; margin-top: 1em; }
.ics-footer a { color: inherit; }
.ics-brand { display: flex; width: fit-content; align-items: center; gap: 6px; margin-top: 1.25em; font-size: 0.75rem; color: #999; text-decoration: none; }
.ics-brand:hover { color: #666; }
.ics-brand img { height: 18px; width: auto; display: block; }
@media (min-width: 640px) { .ics-brand { margin-left: auto; } }
.ics-error { color: #721c24; background: #f8d7da; padding: 10px 14px; border-radius: 4px; }
';
}

// ── Consent log (admin) ──────────────────────────────────────────────────────
//
// Reads this site's consent records from the Intastellar consent log API with
// a per-domain key from the dashboard (Settings → API keys). The key stays in
// wp_options on this server and is only ever sent to apis.intastellarsolutions.com.

const ICS_CONSENT_LOG_URL = 'https://apis.intastellarsolutions.com/cmp/consent-log';
const ICS_LOG_PAGE_SIZE   = 50;
const ICS_EXPORT_MAX      = 50000;

function ics_api_key() {
    return trim( (string) get_option( 'ics_api_key', '' ) );
}

/** The Intastellar Accounts sign-in, stored by ics_accounts_callback(). */
function ics_token() {
    return (string) get_option( 'ics_token', '' );
}

/** Trades the stored refresh token for a new access token. False when the admin must sign in again. */
function ics_refresh_token() {
    $refresh = (string) get_option( 'ics_refresh_token', '' );
    if ( $refresh === '' ) return false;
    $response = wp_remote_post( ICS_ACCOUNTS_TOKEN, [
        'timeout' => 15,
        'headers' => [ 'Content-Type' => 'application/json', 'Accept' => 'application/json' ],
        'body'    => wp_json_encode( [ 'action' => 'refresh', 'refresh_token' => $refresh, 'key' => ICS_ACCOUNTS_CLIENT ] ),
    ] );
    $data = is_wp_error( $response ) ? null : json_decode( wp_remote_retrieve_body( $response ), true );
    if ( empty( $data['token'] ) || empty( $data['refresh_token'] ) ) return false;
    // The refresh token rotates: keep the new one.
    update_option( 'ics_token', $data['token'], false );
    update_option( 'ics_refresh_token', $data['refresh_token'], false );
    return true;
}

/**
 * One page of the log, or a WP_Error whose message can be shown to the admin.
 * Sends the Accounts sign-in token (refreshed once if it has expired), or the
 * API key when the site was connected with one.
 */
function ics_fetch_consent_log( array $args, $retried = false ) {
    $token = ics_token();
    $key   = ics_api_key();
    if ( $token === '' && $key === '' ) return new WP_Error( 'ics_no_key', __( 'Sign in under Settings → Intastellar Consents first.', 'ics' ) );

    $headers = [ 'Accept' => 'application/json' ];
    if ( $token !== '' ) {
        $args['domain']            = ics_site_domain();
        $headers['Authorization'] = 'Bearer ' . $token;
        if ( get_option( 'ics_connected_as' ) ) $headers['X-User-Email'] = get_option( 'ics_connected_as' );
    } else {
        $headers['X-Api-Key'] = $key;
    }

    $response = wp_remote_get( add_query_arg( array_map( 'rawurlencode', $args ), ICS_CONSENT_LOG_URL ), [ 'timeout' => 20, 'headers' => $headers ] );
    if ( is_wp_error( $response ) ) return $response;

    $code = wp_remote_retrieve_response_code( $response );
    $data = json_decode( wp_remote_retrieve_body( $response ), true );
    // Authentication.php answers a missing or bad token with a bare "Err_…" string.
    $rejected = $code === 401 || ( is_string( $data ) && strpos( $data, 'Err_' ) === 0 );
    if ( $rejected && $token !== '' ) {
        if ( ! $retried && ics_refresh_token() ) return ics_fetch_consent_log( $args, true );
        return new WP_Error( 'ics_signed_out', __( 'Your Intastellar sign-in has expired. Sign in again under Settings → Intastellar Consents.', 'ics' ) );
    }
    if ( $rejected ) return new WP_Error( 'ics_bad_key', __( 'The API key was not accepted. It may have been revoked in the Intastellar dashboard.', 'ics' ) );
    if ( $code === 403 ) return new WP_Error( 'ics_forbidden', sprintf( __( 'Your Intastellar account is not a member of the organisation that owns %s.', 'ics' ), ics_site_domain() ) );
    if ( $code === 404 ) return new WP_Error( 'ics_unknown_domain', sprintf( __( '%s is not added to Intastellar Consents yet. Add it in the Intastellar dashboard first.', 'ics' ), ics_site_domain() ) );
    if ( $code !== 200 || ! is_array( $data ) || ! isset( $data['rows'] ) ) {
        $detail = is_array( $data ) && ! empty( $data['error'] ) ? $data['error'] : "HTTP $code";
        return new WP_Error( 'ics_api_error', sprintf( __( 'The consent log could not be loaded (%s).', 'ics' ), $detail ) );
    }
    return $data;
}

/** YYYY-MM-DD from a request value, or $fallback. */
function ics_request_date( $name, $fallback ) {
    $value = isset( $_GET[ $name ] ) ? sanitize_text_field( wp_unslash( $_GET[ $name ] ) ) : '';
    return preg_match( '/^\d{4}-\d{2}-\d{2}$/', $value ) ? $value : $fallback;
}

/** A UTC ISO timestamp from the API in the site's date and time format and zone. */
function ics_format_log_time( $iso ) {
    $ts = strtotime( (string) $iso );
    return $ts ? wp_date( get_option( 'date_format' ) . ' ' . get_option( 'time_format' ), $ts ) : '—';
}

function ics_choice_mark( $state ) {
    if ( $state === 'accepted' ) return '<span class="ics-log-yes" title="' . esc_attr__( 'Accepted', 'ics' ) . '">✓</span>';
    if ( $state === 'declined' ) return '<span class="ics-log-no" title="' . esc_attr__( 'Declined', 'ics' ) . '">✗</span>';
    return '<span class="ics-log-none" title="' . esc_attr__( 'Not recorded', 'ics' ) . '">—</span>';
}

// Settings → Intastellar Consents: the API key.

function ics_register_settings() {
    register_setting( 'ics_settings', 'ics_api_key', [
        'type'              => 'string',
        'sanitize_callback' => function ( $value ) {
            $value = trim( (string) $value );
            // An empty field keeps the saved key; the page never prints it back.
            if ( $value === '' ) return ics_api_key();
            if ( ! preg_match( '/^inta_ck_[0-9a-f]{40}$/', $value ) ) {
                add_settings_error( 'ics_api_key', 'ics_api_key', __( 'That does not look like an Intastellar API key (inta_ck_…).', 'ics' ) );
                return ics_api_key();
            }
            return $value;
        },
    ] );
}
add_action( 'admin_init', 'ics_register_settings' );

function ics_admin_menu() {
    add_options_page( __( 'Intastellar Consents', 'ics' ), __( 'Intastellar Consents', 'ics' ), 'manage_options', 'ics-settings', 'ics_settings_page' );
    add_menu_page( __( 'Consent log', 'ics' ), __( 'Consent log', 'ics' ), 'manage_options', 'ics-consent-log', 'ics_consent_log_page', 'dashicons-shield', 81 );
}
add_action( 'admin_menu', 'ics_admin_menu' );

// Sign-in with Intastellar Accounts. Accounts redirects back to admin-post.php
// with ?token= (and &refresh_token=); the plugin keeps both and sends the token
// with every consent log request, where functions/Authentication.php verifies it.

const ICS_ACCOUNTS_SIGNIN = 'https://www.intastellaraccounts.com/signin/v2/ws/oauth/oauthchooser';
const ICS_ACCOUNTS_VERIFY = 'https://apis.intastellaraccounts.com/verify';
const ICS_ACCOUNTS_CLIENT = 'd2eefd7f1564fa4c9714000456183a6b0f51e8c9519e1089ec41ce905ffc0c453dfac91ae8645c41ebae9c59e7a6e5233b1339e41a15723a9ba6d934bbb3e92d';
const ICS_ACCOUNTS_TOKEN  = 'https://www.intastellaraccounts.com/signin/v2/ws/oauth/token.php';

function ics_site_domain() {
    return preg_replace( '/^www\./', '', strtolower( (string) wp_parse_url( home_url(), PHP_URL_HOST ) ) );
}

/** The Accounts sign-in URL, with a one-time state tied to this WP user. */
function ics_accounts_signin_url() {
    $state = wp_generate_password( 32, false );
    set_transient( 'ics_auth_state_' . get_current_user_id(), $state, 15 * MINUTE_IN_SECONDS );
    $continue = add_query_arg( [ 'action' => 'ics_accounts_callback', 'state' => $state ], admin_url( 'admin-post.php' ) );
    return add_query_arg( array_map( 'rawurlencode', [
        'service'   => 'Intastellar Consents for WordPress',
        'continue'  => $continue,
        'entryFlow' => base64_encode( 'profile' ),
        'key'       => ICS_ACCOUNTS_CLIENT,
        'passive'   => 'true',
        'flowName'  => 'GeneralOAuthFlow',
        'Entry'     => 'reactauth',
        'scope'     => 'profile',
    ] ), ICS_ACCOUNTS_SIGNIN );
}

/** Shows $message on the settings page after a redirect. */
function ics_flash( $message, $type = 'error' ) {
    set_transient( 'ics_flash_' . get_current_user_id(), [ 'message' => $message, 'type' => $type ], MINUTE_IN_SECONDS );
}

function ics_accounts_callback() {
    if ( ! current_user_can( 'manage_options' ) ) wp_die( esc_html__( 'Not allowed.', 'ics' ), 403 );
    $settings = admin_url( 'options-general.php?page=ics-settings' );

    $state_key = 'ics_auth_state_' . get_current_user_id();
    $expected  = get_transient( $state_key );
    delete_transient( $state_key );
    $state = isset( $_GET['state'] ) ? sanitize_text_field( wp_unslash( $_GET['state'] ) ) : '';
    $token = isset( $_GET['token'] ) ? trim( wp_unslash( $_GET['token'] ) ) : '';
    // If Accounts appends "?token=" to a continue URL that already has a query,
    // it lands inside the state value.
    if ( $token === '' && strpos( $state, '?token=' ) !== false ) {
        [ $state, $token ] = explode( '?token=', $state, 2 );
    }
    if ( ! $expected || ! hash_equals( $expected, $state ) || $token === '' || ! preg_match( '/^[A-Za-z0-9._=\-\/+]+$/', $token ) ) {
        ics_flash( __( 'Sign-in did not complete. Please try again.', 'ics' ) );
        wp_safe_redirect( $settings );
        exit;
    }

    // The account's email, which the membership check compares with the token.
    $email   = '';
    $account = wp_remote_get( ICS_ACCOUNTS_VERIFY, [ 'timeout' => 15, 'headers' => [ 'Authorization' => 'Bearer ' . $token ] ] );
    if ( ! is_wp_error( $account ) ) {
        $result = json_decode( wp_remote_retrieve_body( $account ), true );
        $user   = $result['account']['user'] ?? [];
        $email  = (string) ( $user['email'] ?? $user[0]['email'] ?? '' );
    }

    $refresh = isset( $_GET['refresh_token'] ) ? trim( wp_unslash( $_GET['refresh_token'] ) ) : '';
    update_option( 'ics_token', $token, false );
    update_option( 'ics_refresh_token', preg_match( '/^[A-Za-z0-9._=\-\/+]+$/', $refresh ) ? $refresh : '', false );
    update_option( 'ics_connected_as', $email, false );

    // Check right away that this account may read the site's log.
    $check = ics_fetch_consent_log( [ 'limit' => 1 ] );
    if ( is_wp_error( $check ) ) {
        ics_forget_signin();
        ics_flash( $check->get_error_message() );
        wp_safe_redirect( $settings );
        exit;
    }
    wp_safe_redirect( admin_url( 'admin.php?page=ics-consent-log' ) );
    exit;
}
add_action( 'admin_post_ics_accounts_callback', 'ics_accounts_callback' );

function ics_forget_signin() {
    $refresh = (string) get_option( 'ics_refresh_token', '' );
    if ( $refresh !== '' ) {
        wp_remote_post( ICS_ACCOUNTS_TOKEN, [
            'timeout' => 10,
            'headers' => [ 'Content-Type' => 'application/json' ],
            'body'    => wp_json_encode( [ 'action' => 'revoke', 'refresh_token' => $refresh, 'key' => ICS_ACCOUNTS_CLIENT ] ),
        ] );
    }
    delete_option( 'ics_token' );
    delete_option( 'ics_refresh_token' );
    delete_option( 'ics_connected_as' );
}

function ics_disconnect() {
    if ( ! current_user_can( 'manage_options' ) ) wp_die( esc_html__( 'Not allowed.', 'ics' ), 403 );
    check_admin_referer( 'ics_disconnect' );
    ics_forget_signin();
    delete_option( 'ics_api_key' );
    ics_flash( __( 'Disconnected.', 'ics' ), 'success' );
    wp_safe_redirect( admin_url( 'options-general.php?page=ics-settings' ) );
    exit;
}
add_action( 'admin_post_ics_disconnect', 'ics_disconnect' );

function ics_settings_page() {
    if ( ! current_user_can( 'manage_options' ) ) return;
    $key   = ics_token() !== '' || ics_api_key() !== '';
    $flash = get_transient( 'ics_flash_' . get_current_user_id() );
    delete_transient( 'ics_flash_' . get_current_user_id() );
    $check = $key ? ics_fetch_consent_log( [ 'limit' => 1 ] ) : null;
    ?>
    <div class="wrap">
        <h1><?php esc_html_e( 'Intastellar Consents', 'ics' ); ?></h1>
        <?php if ( $flash ) : ?>
            <div class="notice notice-<?php echo $flash['type'] === 'success' ? 'success' : 'error'; ?>"><p><?php echo esc_html( $flash['message'] ); ?></p></div>
        <?php endif; ?>

        <?php if ( ! $key ) : ?>
            <p><?php printf(
                esc_html__( 'Sign in with the Intastellar account you use for Intastellar Consents to show the consent log for %s here in WordPress.', 'ics' ),
                '<strong>' . esc_html( ics_site_domain() ) . '</strong>'
            ); ?></p>
            <p><a class="button button-primary button-hero" href="<?php echo esc_url( ics_accounts_signin_url() ); ?>"><?php esc_html_e( 'Sign in with Intastellar Accounts', 'ics' ); ?></a></p>
        <?php else : ?>
            <p>
                <?php if ( is_wp_error( $check ) ) : ?>
                    <span style="color:#b32d2e">✗ <?php echo esc_html( $check->get_error_message() ); ?></span>
                <?php else : ?>
                    <span style="color:#008a20">✓ <?php printf( esc_html__( 'Connected to %s.', 'ics' ), '<strong>' . esc_html( $check['domain'] ) . '</strong>' ); ?></span>
                    <?php if ( get_option( 'ics_connected_as' ) ) printf( ' ' . esc_html__( 'Signed in as %s.', 'ics' ), esc_html( get_option( 'ics_connected_as' ) ) ); ?>
                    <a href="<?php echo esc_url( admin_url( 'admin.php?page=ics-consent-log' ) ); ?>"><?php esc_html_e( 'Open the consent log', 'ics' ); ?></a>
                <?php endif; ?>
            </p>
            <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
                <input type="hidden" name="action" value="ics_disconnect">
                <?php wp_nonce_field( 'ics_disconnect' ); ?>
                <?php submit_button( __( 'Disconnect', 'ics' ), 'secondary', 'submit', false ); ?>
            </form>
        <?php endif; ?>

        <details style="margin-top:2em">
            <summary><?php esc_html_e( 'Use an API key instead', 'ics' ); ?></summary>
            <p><?php esc_html_e( 'For sites whose admins have no Intastellar account: create a key in the Intastellar dashboard under Settings → API keys and paste it here.', 'ics' ); ?></p>
            <form method="post" action="options.php">
                <?php settings_fields( 'ics_settings' ); ?>
                <input type="password" name="ics_api_key" class="regular-text code" autocomplete="off" aria-label="<?php esc_attr_e( 'API key', 'ics' ); ?>"
                       placeholder="<?php echo esc_attr( ics_api_key() ? substr( ics_api_key(), 0, 14 ) . '…' : 'inta_ck_…' ); ?>">
                <?php submit_button( __( 'Save key', 'ics' ), 'secondary', 'submit', false ); ?>
            </form>
        </details>
    </div>
    <?php
}

// Consent log page.

function ics_consent_log_page() {
    if ( ! current_user_can( 'manage_options' ) ) return;
    $to     = ics_request_date( 'to', gmdate( 'Y-m-d' ) );
    $from   = ics_request_date( 'from', gmdate( 'Y-m-d', strtotime( '-29 days' ) ) );
    $paged  = max( 1, (int) ( $_GET['paged'] ?? 1 ) );
    $data   = ics_fetch_consent_log( [ 'from' => $from, 'to' => $to, 'limit' => ICS_LOG_PAGE_SIZE, 'offset' => ( $paged - 1 ) * ICS_LOG_PAGE_SIZE ] );
    $export = wp_nonce_url( add_query_arg( [ 'action' => 'ics_consent_log_csv', 'from' => $from, 'to' => $to ], admin_url( 'admin-post.php' ) ), 'ics_consent_log_csv' );
    ?>
    <div class="wrap ics-log">
        <h1 class="wp-heading-inline"><?php esc_html_e( 'Consent log', 'ics' ); ?></h1>
        <?php if ( ! is_wp_error( $data ) ) : ?>
            <a href="<?php echo esc_url( $export ); ?>" class="page-title-action"><?php esc_html_e( 'Export CSV', 'ics' ); ?></a>
        <?php endif; ?>
        <hr class="wp-header-end">

        <?php if ( is_wp_error( $data ) ) : ?>
            <div class="notice notice-error"><p>
                <?php echo esc_html( $data->get_error_message() ); ?>
                <?php if ( ics_token() === '' && ics_api_key() === '' ) : ?>
                    <a href="<?php echo esc_url( admin_url( 'options-general.php?page=ics-settings' ) ); ?>"><?php esc_html_e( 'Open settings', 'ics' ); ?></a>
                <?php endif; ?>
            </p></div>
        <?php else :
            $total = (int) $data['total'];
            $pages = max( 1, (int) ceil( $total / ICS_LOG_PAGE_SIZE ) ); ?>
            <form method="get" class="ics-log-filter">
                <input type="hidden" name="page" value="ics-consent-log">
                <label><?php esc_html_e( 'From', 'ics' ); ?> <input type="date" name="from" value="<?php echo esc_attr( $data['from'] ); ?>"></label>
                <label><?php esc_html_e( 'To', 'ics' ); ?> <input type="date" name="to" value="<?php echo esc_attr( $data['to'] ); ?>"></label>
                <?php submit_button( __( 'Show', 'ics' ), 'secondary', '', false ); ?>
                <span class="ics-log-count">
                    <?php printf(
                        /* translators: 1: number of decisions, 2: domain */
                        esc_html( _n( '%1$s consent decision on %2$s. Times are in this site\'s time zone.', '%1$s consent decisions on %2$s. Times are in this site\'s time zone.', $total, 'ics' ) ),
                        esc_html( number_format_i18n( $total ) ),
                        '<strong>' . esc_html( $data['domain'] ) . '</strong>'
                    ); ?>
                </span>
            </form>

            <table class="widefat striped ics-log-table">
                <thead><tr>
                    <th><?php esc_html_e( 'Time', 'ics' ); ?></th>
                    <th><?php esc_html_e( 'Visitor ID', 'ics' ); ?></th>
                    <th class="ics-log-c"><?php esc_html_e( 'Necessary', 'ics' ); ?></th>
                    <th class="ics-log-c"><?php esc_html_e( 'Functional', 'ics' ); ?></th>
                    <th class="ics-log-c"><?php esc_html_e( 'Analytics', 'ics' ); ?></th>
                    <th class="ics-log-c"><?php esc_html_e( 'Marketing', 'ics' ); ?></th>
                    <th><?php esc_html_e( 'Method', 'ics' ); ?></th>
                    <th><?php esc_html_e( 'Country', 'ics' ); ?></th>
                    <th><?php esc_html_e( 'Page', 'ics' ); ?></th>
                </tr></thead>
                <tbody>
                <?php if ( empty( $data['rows'] ) ) : ?>
                    <tr><td colspan="9"><?php esc_html_e( 'No consent decisions in this period.', 'ics' ); ?></td></tr>
                <?php endif; ?>
                <?php foreach ( $data['rows'] as $row ) :
                    $path = $row['page'] ? ( wp_parse_url( $row['page'], PHP_URL_PATH ) ?: '/' ) : '—'; ?>
                    <tr>
                        <td><?php echo esc_html( ics_format_log_time( $row['timestamp'] ) ); ?></td>
                        <td><code><?php echo esc_html( $row['visitor'] ); ?></code></td>
                        <?php foreach ( [ 'necessary', 'functional', 'analytics', 'marketing' ] as $category ) : ?>
                            <td class="ics-log-c"><?php echo ics_choice_mark( $row['choices'][ $category ] ?? 'missing' ); ?></td>
                        <?php endforeach; ?>
                        <td><?php echo esc_html( $row['method'] ? ucwords( str_replace( '_', ' ', $row['method'] ) ) : '—' ); ?></td>
                        <td><?php echo esc_html( implode( ' · ', array_filter( [ $row['country'], $row['region'] ] ) ) ?: '—' ); ?></td>
                        <td title="<?php echo esc_attr( $row['page'] ?? '' ); ?>"><?php echo esc_html( $path ); ?></td>
                    </tr>
                <?php endforeach; ?>
                </tbody>
            </table>

            <?php if ( $pages > 1 ) : ?>
                <div class="tablenav bottom"><div class="tablenav-pages">
                    <?php echo paginate_links( [
                        'base'    => add_query_arg( 'paged', '%#%' ),
                        'format'  => '',
                        'current' => $paged,
                        'total'   => $pages,
                    ] ); ?>
                </div></div>
            <?php endif; ?>
        <?php endif; ?>
    </div>
    <style>
        .ics-log-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 12px 0; }
        .ics-log-count { color: #646970; }
        .ics-log-table .ics-log-c { text-align: center; width: 1%; white-space: nowrap; }
        .ics-log-yes { color: #008a20; font-weight: 600; }
        .ics-log-no { color: #b32d2e; font-weight: 600; }
        .ics-log-none { color: #a7aaad; }
        .ics-log-table code { font-size: 12px; background: none; padding: 0; }
    </style>
    <?php
}

// CSV export of the selected period, paged through the API 500 at a time.

function ics_consent_log_csv() {
    if ( ! current_user_can( 'manage_options' ) ) wp_die( esc_html__( 'Not allowed.', 'ics' ), 403 );
    check_admin_referer( 'ics_consent_log_csv' );
    $to   = ics_request_date( 'to', gmdate( 'Y-m-d' ) );
    $from = ics_request_date( 'from', gmdate( 'Y-m-d', strtotime( '-29 days' ) ) );

    $first = ics_fetch_consent_log( [ 'from' => $from, 'to' => $to, 'limit' => 500, 'offset' => 0, 'order' => 'asc' ] );
    if ( is_wp_error( $first ) ) wp_die( esc_html( $first->get_error_message() ) );

    nocache_headers();
    header( 'Content-Type: text/csv; charset=utf-8' );
    header( 'Content-Disposition: attachment; filename="consent-log-' . sanitize_file_name( $first['domain'] ) . "-$from-$to.csv\"" );
    $out = fopen( 'php://output', 'w' );
    fwrite( $out, "\xEF\xBB\xBF" ); // BOM, so Excel reads UTF-8
    fputcsv( $out, [ 'timestamp_utc', 'visitor_id', 'necessary', 'functional', 'analytics', 'marketing', 'method', 'regulation', 'country', 'region', 'language', 'page', 'banner_version' ] );

    $page = $first;
    $offset = 0;
    while ( true ) {
        foreach ( $page['rows'] as $r ) {
            $cells = [ $r['timestamp'], $r['visitor'], $r['choices']['necessary'], $r['choices']['functional'], $r['choices']['analytics'], $r['choices']['marketing'],
                $r['method'], $r['regulation'], $r['country'], $r['region'], $r['language'], $r['page'], $r['bannerVersion'] ];
            // Spreadsheet formula injection: text starting with = + - @ is read as a formula.
            fputcsv( $out, array_map( function ( $v ) { $v = (string) $v; return preg_match( '/^[=+\-@\t\r]/', $v ) ? "'" . $v : $v; }, $cells ) );
        }
        $offset += count( $page['rows'] );
        if ( count( $page['rows'] ) < 500 || $offset >= min( (int) $page['total'], ICS_EXPORT_MAX ) ) break;
        $page = ics_fetch_consent_log( [ 'from' => $from, 'to' => $to, 'limit' => 500, 'offset' => $offset, 'order' => 'asc' ] );
        if ( is_wp_error( $page ) ) {
            // Headers are sent, so say it in the file rather than hand over a short export as complete.
            fputcsv( $out, [ 'EXPORT INCOMPLETE: ' . $page->get_error_message() ] );
            break;
        }
    }
    fclose( $out );
    exit;
}
add_action( 'admin_post_ics_consent_log_csv', 'ics_consent_log_csv' );
