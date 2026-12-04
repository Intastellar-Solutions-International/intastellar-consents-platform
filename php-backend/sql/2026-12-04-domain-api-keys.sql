-- API keys that let a site read its own consent log (WordPress plugin).
--
-- Run before uploading analytics/settings/api-keys.php and
-- consents/consent-log.php; both need this table. Only the SHA-256 of a key
-- is stored: the key itself is shown once, when it's created.

CREATE TABLE domain_api_keys (
    id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
    org_id       INT          NOT NULL,
    -- As stored in organisation_domains, so it matches user_consents_tracking.domain.
    domain       VARCHAR(253) NOT NULL,
    label        VARCHAR(80)  NULL,
    -- First characters of the key ("inta_ck_ab12cd"), to tell keys apart in lists.
    key_prefix   CHAR(14)     NOT NULL,
    key_hash     CHAR(64)     NOT NULL,
    created_by   VARCHAR(254) NULL,
    created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME     NULL,
    revoked_at   DATETIME     NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_domain_api_keys_hash (key_hash),
    KEY idx_domain_api_keys_org (org_id, domain)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
