-- Audit log evidence: the legal basis of each purpose when a consent was recorded,
-- from Legal Basis Tracking (Settings → Legal basis), for the regulation that applied.
--
-- Safe to run before or after uploading collect.php, getDomainStatistics.php and
-- cmp/consent-log.php: all check that the column exists before using it. Nothing
-- else changes. Older records stay NULL ("not recorded"): which table was in force
-- when they were given isn't known.

ALTER TABLE user_consents_tracking
    -- {"framework":"GDPR","purposes":{"analytics":"legitimate_interest",…}}
    -- See legalBasisRecord() in consents/collect.php.
    ADD COLUMN legal_basis VARCHAR(700) NULL;
