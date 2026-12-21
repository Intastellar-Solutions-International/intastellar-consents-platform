import { getPool } from "./_db.js";
import { formLabel } from "./_form-label.js";
import { validateJwt, withMembership } from "./_member-auth.js";

// Dedup key for form_started/form_submit rows — see docs/analytics-audit-plan.md
// item 7. A real visitor can generate more than one row for the same form
// fill-out: a full-consent session retrying after a flaky network response
// or double-clicking Submit, or (for minimal-consent/anonymous traffic,
// which has no session_id to dedupe by at all) the same, bucketed by a
// short time window instead. Full-consent rows dedupe by session_id;
// minimal-consent rows dedupe by pathname + the raw formId + a 2-second
// time bucket — long enough to absorb a double-click/retry, short enough
// not to collapse two genuinely separate fill-outs of the same form by the
// same anonymous visitor. One shared expression so submits/starters (and
// the top-line totals) can't drift into different dedup rules the way
// starters' and submits' form_id derivation once did.
export const FORM_DEDUP_KEY = `
    CASE WHEN session_id IS NOT NULL THEN session_id::text
         ELSE pathname || ':' || COALESCE(extra_data->>'formId', '') || ':' ||
              FLOOR(EXTRACT(EPOCH FROM received_at) / 2)::text
    END`;

// Normalizes a raw formId the same way on both sides of the submits/starters
// join below — previously only `starters` remapped the placeholder values
// ('form'/'unknown'/empty) to the submit action path; `submits` didn't,
// risking a join-key mismatch for any form whose id happens to be a
// placeholder on one side and not the other.
export const FORM_ID_CASE = `
    CASE
        WHEN extra_data->>'formId' IN ('form','unknown') OR extra_data->>'formId' IS NULL OR extra_data->>'formId' = ''
        THEN COALESCE(NULLIF(split_part(extra_data->>'action', '?', 1), ''), 'form')
        ELSE extra_data->>'formId'
    END`;

// Readable form names (widget GUIDs, builder ids, CSS-module hashes) — see
// api/_form-label.js, shared with the dashboard.
export const humanizeFormLabel = formLabel;
/**
 * GET /api/analytics-forms?domain=<domain>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>
 *
 * Returns aggregated form analytics:
 *   - totals: submissions, starters, completion rate
 *   - daily: submissions per day (for trend chart)
 *   - forms: per-form breakdown with submission count, starter count, completion rate, top pages
 *   - topPages: pages with the most form submissions
 *
 * Requires: Authorization: Bearer <token>   Organisation: <org_id>
 */
const ALLOWED_ORIGINS = [
    "https://www.intastellarconsents.com",
    "https://www.consentsmanagement.com",
    "https://analytics.consentsmanagement.com",
    "https://consentsplatform.com",
    "http://localhost:8080",
    "http://localhost:3000",
];

function setCors(req, res) {
    const origin = req.headers.origin || "";
    if (ALLOWED_ORIGINS.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Organisation,Content-Type");
}

async function handler(req, res) {
    setCors(req, res);
    if (req.method === "OPTIONS") return res.status(204).end();

    const payload = validateJwt(req.headers.authorization);
    if (!payload) return res.status(401).json({ error: "Unauthorized" });

    const orgId = parseInt(req.headers.organisation, 10);
    if (!orgId || isNaN(orgId)) return res.status(400).json({ error: "Missing Organisation header" });

    if (req.method !== "GET") return res.status(405).end();

    const { domain, from, to } = req.query;
    if (!domain) return res.status(400).json({ error: "domain required" });

    const fromDate = from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const toDate   = to   || new Date().toISOString().slice(0, 10);

    const db = getPool();

    // Resolve site_id from domain + org
    const siteRes = await db.query(
        `SELECT id FROM analytics_sites WHERE domain = $1 AND organisation_id = $2 LIMIT 1`,
        [domain, orgId]
    ).catch(() => ({ rows: [] }));

    if (!siteRes.rows.length) return res.status(404).json({ error: "Site not found" });
    const siteId = siteRes.rows[0].id;

    const [totalsRes, dailyRes, formsRes, topPagesRes, deviceRes, abandonRes, errorsRes, fieldErrorsRes, recoveryRes, timeRes, stepRes, geoRes, acqChannelRes, acqReferrerRes, acqPagesRes] = await Promise.all([
        // Overall submission + starter counts — two variants in one query:
        //   all events (any consent level, no session_id requirement) for the
        //   top-line KPIs, AND session-linked events only (session_id IS NOT NULL)
        //   for the session abandonment table. Keeping both in one pass avoids
        //   a second round-trip and makes the denominator mismatch explicit in
        //   the response so the frontend can surface it to the user.
        db.query(`
            SELECT
                COUNT(DISTINCT CASE WHEN name = 'form_submit'  THEN ${FORM_DEDUP_KEY} END) AS submissions,
                COUNT(DISTINCT CASE WHEN name = 'form_started' THEN ${FORM_DEDUP_KEY} END) AS starters,
                COUNT(DISTINCT CASE WHEN name = 'form_submit'  AND session_id IS NOT NULL THEN session_id::text END) AS session_submissions,
                COUNT(DISTINCT CASE WHEN name = 'form_started' AND session_id IS NOT NULL THEN session_id::text END) AS session_starters
            FROM analytics_custom_events
            WHERE site_id = $1
              AND received_at >= $2::date
              AND received_at <  $3::date + interval '1 day'
              AND name IN ('form_submit', 'form_started')
        `, [siteId, fromDate, toDate]),

        // Daily submission trend
        db.query(`
            SELECT
                DATE_TRUNC('day', received_at)::date AS day,
                COUNT(*)                              AS submissions
            FROM analytics_custom_events
            WHERE site_id = $1
              AND received_at >= $2::date
              AND received_at <  $3::date + interval '1 day'
              AND name = 'form_submit'
            GROUP BY 1
            ORDER BY 1
        `, [siteId, fromDate, toDate]),

        // Per-form breakdown. Counted per form across all its pages — summing
        // per-page counts counted one visit several times when the form sits on
        // pages with an id in the address (a booking flow). Completion compares
        // consented visits only: a submission without consent has no session to
        // tie it to a start, and one with no start at all is often a bot.
        db.query(`
            WITH submits AS (
                SELECT
                    ${FORM_ID_CASE} AS form_id,
                    split_part(extra_data->>'action', '?', 1)               AS form_action,
                    extra_data->>'provider'                                 AS provider,
                    regexp_replace(pathname, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g') AS pathname,
                    ${FORM_DEDUP_KEY}                                        AS dk,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
            ),
            starters AS (
                SELECT
                    ${FORM_ID_CASE} AS form_id,
                    COUNT(DISTINCT ${FORM_DEDUP_KEY}) AS starters,
                    COUNT(DISTINCT session_id)        AS session_starters
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_started'
                GROUP BY 1
            ),
            per_form AS (
                SELECT
                    s.form_id,
                    MAX(s.form_action)                     AS form_action,
                    MAX(s.provider)                        AS provider,
                    COUNT(DISTINCT s.dk)                   AS submissions,
                    COUNT(DISTINCT s.session_id)           AS session_submissions,
                    COUNT(DISTINCT s.dk) FILTER (WHERE s.session_id IS NULL) AS anonymous_submissions,
                    COUNT(DISTINCT s.pathname)             AS page_count,
                    mode() WITHIN GROUP (ORDER BY s.pathname) AS top_page
                FROM submits s
                GROUP BY s.form_id
            )
            SELECT
                p.form_id, p.form_action, p.provider, p.submissions,
                p.session_submissions, p.anonymous_submissions,
                COALESCE(st.starters, 0)         AS starters,
                COALESCE(st.session_starters, 0) AS session_starters,
                p.page_count, p.top_page,
                CASE WHEN COALESCE(st.session_starters, 0) > 0
                     THEN LEAST(100, ROUND(p.session_submissions::numeric / st.session_starters * 100, 1))
                     ELSE NULL
                END AS completion_rate
            FROM per_form p
            LEFT JOIN starters st USING (form_id)
            ORDER BY p.submissions DESC
            LIMIT 50
        `, [siteId, fromDate, toDate]),

        // Top pages by form submission volume
        db.query(`
            SELECT
                pathname,
                COUNT(*) AS submissions
            FROM analytics_custom_events
            WHERE site_id = $1
              AND received_at >= $2::date
              AND received_at <  $3::date + interval '1 day'
              AND name = 'form_submit'
            GROUP BY pathname
            ORDER BY submissions DESC
            LIMIT 20
        `, [siteId, fromDate, toDate]),

        // Device type breakdown: started vs submitted vs errors per device.
        // Deduplicates the same way the per-form breakdown above does — see
        // FORM_DEDUP_KEY — so retries don't inflate submitted above started
        // for minimal-consent/anonymous traffic either, not just full-consent
        // sessions.
        db.query(`
            WITH dc AS (
                SELECT
                    COALESCE(device_type, 'unknown') AS device,
                    COUNT(DISTINCT CASE WHEN name = 'form_started' THEN ${FORM_DEDUP_KEY} END) AS started,
                    COUNT(DISTINCT CASE WHEN name = 'form_submit'  THEN ${FORM_DEDUP_KEY} END) AS submitted,
                    COUNT(*) FILTER (WHERE name = 'form_error') AS errors
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name IN ('form_started', 'form_submit', 'form_error')
                GROUP BY 1
            )
            SELECT
                device,
                started,
                submitted,
                errors,
                CASE WHEN started > 0
                     THEN LEAST(100, ROUND(submitted::numeric / started * 100, 1))
                     ELSE NULL END AS completion_rate,
                CASE WHEN started > 0
                     THEN ROUND(errors::numeric / started * 100, 1)
                     ELSE NULL END AS error_rate
            FROM dc
            ORDER BY started DESC
        `, [siteId, fromDate, toDate]),

        // Session abandonment: per-form started/abandoned counts, rate, and dropout field
        db.query(`
            WITH started_sessions AS (
                SELECT
                    session_id,
                    CASE
                        WHEN extra_data->>'formId' IN ('form','unknown') OR extra_data->>'formId' IS NULL OR extra_data->>'formId' = ''
                        THEN COALESCE(NULLIF(split_part(extra_data->>'action', '?', 1), ''), 'form')
                        ELSE extra_data->>'formId'
                    END AS form_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_started'
                  AND session_id IS NOT NULL
                GROUP BY 1, 2
            ),
            submitted_sessions AS (
                SELECT DISTINCT
                    session_id,
                    COALESCE(NULLIF(extra_data->>'formId', ''), 'unknown') AS form_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND session_id IS NOT NULL
            ),
            session_status AS (
                SELECT
                    s.form_id,
                    s.session_id,
                    (sub.session_id IS NULL) AS abandoned
                FROM started_sessions s
                LEFT JOIN submitted_sessions sub USING (session_id, form_id)
            ),
            last_field AS (
                SELECT DISTINCT ON (f.session_id, COALESCE(f.extra_data->>'formId','unknown'))
                    f.session_id,
                    COALESCE(f.extra_data->>'formId', 'unknown') AS form_id,
                    f.extra_data->>'field'                        AS last_field,
                    COUNT(*) OVER (PARTITION BY f.session_id, COALESCE(f.extra_data->>'formId','unknown'))
                        AS fields_touched
                FROM analytics_custom_events f
                WHERE f.site_id = $1
                  AND f.received_at >= $2::date
                  AND f.received_at <  $3::date + interval '1 day'
                  AND f.name = 'form_field_focus'
                  AND f.session_id IS NOT NULL
                ORDER BY f.session_id, COALESCE(f.extra_data->>'formId','unknown'), f.received_at DESC
            ),
            field_counts AS (
                SELECT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    MAX((extra_data->>'fieldCount')::int)       AS total_fields
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND (extra_data->>'fieldCount') IS NOT NULL
                GROUP BY 1
            )
            SELECT
                ss.form_id,
                COUNT(*)                                             AS total_started,
                COUNT(*) FILTER (WHERE ss.abandoned)                 AS abandoned_sessions,
                ROUND(
                    COUNT(*) FILTER (WHERE ss.abandoned)::numeric / NULLIF(COUNT(*), 0) * 100,
                1)                                                   AS abandonment_rate,
                MODE() WITHIN GROUP (ORDER BY lf.last_field)
                    FILTER (WHERE ss.abandoned)                      AS top_dropout_field,
                ROUND(AVG(lf.fields_touched) FILTER (WHERE ss.abandoned), 1)
                                                                     AS avg_fields_touched,
                fc.total_fields
            FROM session_status ss
            LEFT JOIN last_field lf
                   ON lf.session_id = ss.session_id AND lf.form_id = ss.form_id
            LEFT JOIN field_counts fc ON fc.form_id = ss.form_id
            GROUP BY ss.form_id, fc.total_fields
            ORDER BY abandoned_sessions DESC
            LIMIT 30
        `, [siteId, fromDate, toDate]),

        // Form errors — validation, network, and server errors. A validation
        // message is the browser's own text in the visitor's language, so one
        // problem ("from" left empty) arrived as a row per language; those group
        // by form + field + reason, with one message kept as an example.
        db.query(`
            WITH e AS (
                SELECT
                    COALESCE(extra_data->>'formId', 'unknown')       AS form_id,
                    COALESCE(extra_data->>'formClass', '')            AS form_class,
                    COALESCE(extra_data->>'errorType', 'validation')  AS error_type,
                    extra_data->>'field'                              AS field,
                    extra_data->>'fieldType'                          AS field_type,
                    -- Older trackers sent no reason; a list, box or radio can only fail "required"
                    COALESCE(extra_data->>'reason',
                        CASE WHEN extra_data->>'errorType' = 'validation'
                              AND extra_data->>'fieldType' IN ('select-one', 'select-multiple', 'checkbox', 'radio')
                             THEN 'valueMissing' END)                AS reason,
                    extra_data->>'message'                            AS message
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_error'
            )
            SELECT form_id, form_class, error_type, field,
                   MAX(field_type)                                      AS field_type,
                   MAX(reason)                                          AS reason,
                   MODE() WITHIN GROUP (ORDER BY message)               AS message,
                   COUNT(DISTINCT message)                              AS messages,
                   COUNT(*)                                             AS occurrences
            FROM e
            GROUP BY form_id, form_class, error_type, field,
                     CASE WHEN error_type = 'validation' THEN COALESCE(field_type, '') || '|' || COALESCE(reason, '') ELSE message END
            ORDER BY occurrences DESC
            LIMIT 50
        `, [siteId, fromDate, toDate]),

        // Field-level error breakdown — which field caused the error AND led to
        // the session abandoning (dropout_sessions = error sessions that never
        // submitted). blocking_rate = dropout / error_sessions. Only covers
        // errors with a field value (validation errors); network/server errors
        // have NULL field and are excluded by the WHERE clause.
        db.query(`
            WITH error_sessions AS (
                SELECT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    extra_data->>'field'                        AS field,
                    session_id,
                    COUNT(*)                                    AS error_count
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_error'
                  AND extra_data->>'field' IS NOT NULL
                  AND session_id IS NOT NULL
                GROUP BY 1, 2, 3
            ),
            submitted_sessions AS (
                SELECT DISTINCT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND session_id IS NOT NULL
            )
            SELECT
                es.form_id,
                es.field,
                COUNT(DISTINCT es.session_id)                                               AS error_sessions,
                SUM(es.error_count)                                                          AS total_errors,
                COUNT(DISTINCT es.session_id) FILTER (WHERE ss.session_id IS NULL)          AS dropout_sessions,
                ROUND(
                    COUNT(DISTINCT es.session_id) FILTER (WHERE ss.session_id IS NULL)::numeric /
                    NULLIF(COUNT(DISTINCT es.session_id), 0) * 100,
                1)                                                                           AS blocking_rate
            FROM error_sessions es
            LEFT JOIN submitted_sessions ss ON ss.form_id = es.form_id AND ss.session_id = es.session_id
            GROUP BY es.form_id, es.field
            ORDER BY dropout_sessions DESC, total_errors DESC
            LIMIT 100
        `, [siteId, fromDate, toDate]),

        // Error recovery rate — of sessions that hit any form_error, what % went
        // on to successfully submit anyway. Low recovery = errors are blocking;
        // high recovery = errors are annoying but not fatal.
        db.query(`
            WITH error_sessions AS (
                SELECT DISTINCT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_error'
                  AND session_id IS NOT NULL
            ),
            submitted_sessions AS (
                SELECT DISTINCT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND session_id IS NOT NULL
            )
            SELECT
                es.form_id,
                COUNT(DISTINCT es.session_id)                AS error_sessions,
                COUNT(DISTINCT ss.session_id)                AS recovered_sessions,
                ROUND(
                    COUNT(DISTINCT ss.session_id)::numeric /
                    NULLIF(COUNT(DISTINCT es.session_id), 0) * 100,
                1)                                           AS recovery_rate
            FROM error_sessions es
            LEFT JOIN submitted_sessions ss ON ss.form_id = es.form_id AND ss.session_id = es.session_id
            GROUP BY es.form_id
            ORDER BY error_sessions DESC
            LIMIT 30
        `, [siteId, fromDate, toDate]),

        // Time-to-complete: median and average seconds from first field_focus to
        // form_submit, per form. Requires at least 2 matched sessions to be
        // statistically meaningful (HAVING clause). Only session-linked events
        // have both timestamps linkable — no session_id = no usable pair.
        db.query(`
            WITH first_focus AS (
                SELECT
                    CASE
                        WHEN extra_data->>'formId' IN ('form','unknown') OR extra_data->>'formId' IS NULL OR extra_data->>'formId' = ''
                        THEN COALESCE(NULLIF(split_part(extra_data->>'action', '?', 1), ''), 'form')
                        ELSE extra_data->>'formId'
                    END AS form_id,
                    session_id,
                    MIN(received_at) AS focus_at
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_field_focus'
                  AND session_id IS NOT NULL
                GROUP BY 1, 2
            ),
            submits AS (
                SELECT
                    COALESCE(NULLIF(extra_data->>'formId', ''), 'unknown') AS form_id,
                    session_id,
                    MIN(received_at) AS submit_at
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND session_id IS NOT NULL
                GROUP BY 1, 2
            )
            SELECT
                ff.form_id,
                COUNT(*)                                                          AS sessions,
                ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (
                    ORDER BY EXTRACT(EPOCH FROM (s.submit_at - ff.focus_at))
                ))                                                                AS median_seconds,
                ROUND(AVG(EXTRACT(EPOCH FROM (s.submit_at - ff.focus_at))))      AS avg_seconds
            FROM first_focus ff
            JOIN submits s ON s.form_id = ff.form_id AND s.session_id = ff.session_id
            WHERE s.submit_at > ff.focus_at
            GROUP BY ff.form_id
            HAVING COUNT(*) >= 2
            ORDER BY sessions DESC
            LIMIT 30
        `, [siteId, fromDate, toDate]),

        // Multi-step progress: for each (form, step), how many sessions reached
        // that step and how many eventually submitted. Requires form_step events
        // fired by the embed's Next/Continue button detector or data-analytics-step
        // attribute changes. Sorted by reached DESC so step order in the frontend
        // follows natural funnel depth (most reached = earliest step).
        db.query(`
            WITH step_sessions AS (
                SELECT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    extra_data->>'step'                         AS step,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_step'
                  AND extra_data->>'step' IS NOT NULL
                  AND session_id IS NOT NULL
                GROUP BY 1, 2, 3
            ),
            submitted AS (
                SELECT DISTINCT
                    COALESCE(extra_data->>'formId', 'unknown') AS form_id,
                    session_id
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name = 'form_submit'
                  AND session_id IS NOT NULL
            )
            SELECT
                ss.form_id,
                ss.step,
                COUNT(DISTINCT ss.session_id)                     AS reached,
                COUNT(DISTINCT sub.session_id)                    AS completed,
                ROUND(
                    COUNT(DISTINCT sub.session_id)::numeric /
                    NULLIF(COUNT(DISTINCT ss.session_id), 0) * 100, 1
                )                                                  AS completion_rate
            FROM step_sessions ss
            LEFT JOIN submitted sub ON sub.form_id = ss.form_id AND sub.session_id = ss.session_id
            GROUP BY ss.form_id, ss.step
            ORDER BY ss.form_id, reached DESC
            LIMIT 100
        `, [siteId, fromDate, toDate]),

        // Geographic breakdown: submissions, starters, errors and completion rate
        // per country. country_code is set by the ingest endpoint from the
        // request's IP — present only when geolocation is enabled.
        // Deduplicates the same way as the per-form breakdown — see
        // FORM_DEDUP_KEY — so retries don't inflate submitted above started.
        db.query(`
            WITH gc AS (
                SELECT
                    COALESCE(NULLIF(country_code, ''), '??') AS country,
                    COUNT(DISTINCT CASE WHEN name = 'form_started' THEN ${FORM_DEDUP_KEY} END) AS starters,
                    COUNT(DISTINCT CASE WHEN name = 'form_submit'  THEN ${FORM_DEDUP_KEY} END) AS submissions,
                    COUNT(*) FILTER (WHERE name = 'form_error') AS errors
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name IN ('form_started', 'form_submit', 'form_error')
                GROUP BY 1
            )
            SELECT
                country,
                starters,
                submissions,
                errors,
                CASE WHEN starters > 0
                     THEN LEAST(100, ROUND(submissions::numeric / starters * 100, 1))
                     ELSE NULL END AS completion_rate
            FROM gc
            WHERE starters + submissions > 0
            ORDER BY starters DESC, submissions DESC
            LIMIT 50
        `, [siteId, fromDate, toDate]),

        // Acquisition channels: UTM source / medium / campaign → form funnel.
        // Deduplicates the same way as the per-form breakdown — see
        // FORM_DEDUP_KEY. Events without any UTM params appear as (direct) /
        // (none) / (none).
        db.query(`
            WITH ch AS (
                SELECT
                    COALESCE(NULLIF(utm_source,   ''), '(direct)') AS source,
                    COALESCE(NULLIF(utm_medium,   ''), '(none)')   AS medium,
                    COALESCE(NULLIF(utm_campaign, ''), '(none)')   AS campaign,
                    COUNT(DISTINCT CASE WHEN name = 'form_started' THEN ${FORM_DEDUP_KEY} END) AS starters,
                    COUNT(DISTINCT CASE WHEN name = 'form_submit'  THEN ${FORM_DEDUP_KEY} END) AS submissions,
                    COUNT(*) FILTER (WHERE name = 'form_error') AS errors
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name IN ('form_started', 'form_submit', 'form_error')
                GROUP BY 1, 2, 3
            )
            SELECT
                source, medium, campaign,
                starters, submissions, errors,
                CASE WHEN starters > 0
                     THEN LEAST(100, ROUND(submissions::numeric / starters * 100, 1))
                     ELSE NULL END AS completion_rate
            FROM ch
            WHERE starters + submissions > 0
            ORDER BY starters DESC, submissions DESC
            LIMIT 50
        `, [siteId, fromDate, toDate]),

        // Referrer → form funnel. Joins session's first referrer from analytics_events
        // (which stores referrer_host on pageviews) to the session's form events.
        // Session-linked only — requires full consent.
        db.query(`
            WITH session_referrers AS (
                SELECT DISTINCT ON (session_id)
                    session_id,
                    COALESCE(NULLIF(referrer_host, ''), '(direct)') AS referrer
                FROM analytics_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND session_id IS NOT NULL
                ORDER BY session_id, received_at ASC
            ),
            ref_agg AS (
                SELECT
                    sr.referrer,
                    COUNT(DISTINCT CASE WHEN ce.name = 'form_started' THEN ce.session_id END) AS starters,
                    COUNT(DISTINCT CASE WHEN ce.name = 'form_submit'  THEN ce.session_id END) AS submissions,
                    COUNT(*) FILTER (WHERE ce.name = 'form_error') AS errors
                FROM analytics_custom_events ce
                JOIN session_referrers sr ON sr.session_id = ce.session_id
                WHERE ce.site_id = $1
                  AND ce.received_at >= $2::date
                  AND ce.received_at <  $3::date + interval '1 day'
                  AND ce.name IN ('form_started', 'form_submit', 'form_error')
                GROUP BY sr.referrer
            )
            SELECT
                referrer,
                starters, submissions, errors,
                CASE WHEN starters > 0
                     THEN LEAST(100, ROUND(submissions::numeric / starters * 100, 1))
                     ELSE NULL END AS completion_rate
            FROM ref_agg
            WHERE starters + submissions > 0
            ORDER BY starters DESC, submissions DESC
            LIMIT 30
        `, [siteId, fromDate, toDate]),

        // Form engagement by page: starts + submissions + completion rate per pathname.
        // More useful than submission-only top pages because it surfaces pages where
        // users start but don't finish. Deduplicates the same way as the
        // per-form breakdown — see FORM_DEDUP_KEY.
        db.query(`
            WITH pg AS (
                SELECT
                    pathname,
                    COUNT(DISTINCT CASE WHEN name = 'form_started' THEN ${FORM_DEDUP_KEY} END) AS starters,
                    COUNT(DISTINCT CASE WHEN name = 'form_submit'  THEN ${FORM_DEDUP_KEY} END) AS submissions,
                    COUNT(*) FILTER (WHERE name = 'form_error') AS errors
                FROM analytics_custom_events
                WHERE site_id = $1
                  AND received_at >= $2::date
                  AND received_at <  $3::date + interval '1 day'
                  AND name IN ('form_started', 'form_submit', 'form_error')
                  AND pathname IS NOT NULL
                GROUP BY pathname
            )
            SELECT
                pathname,
                starters, submissions, errors,
                CASE WHEN starters > 0
                     THEN LEAST(100, ROUND(submissions::numeric / starters * 100, 1))
                     ELSE NULL END AS completion_rate
            FROM pg
            WHERE starters + submissions > 0
            ORDER BY starters DESC, submissions DESC
            LIMIT 30
        `, [siteId, fromDate, toDate]),

    ]).catch(e => {
        console.error('analytics-forms query error:', e.message);
        return Array.from({ length: 15 }, () => ({ rows: [] }));
    });

    const totals = totalsRes.rows[0] || {};
    const submissions = parseInt(totals.submissions, 10) || 0;
    const starters    = parseInt(totals.starters,    10) || 0;

    const sessionSubmissions = parseInt(totals.session_submissions, 10) || 0;
    const sessionStarters    = parseInt(totals.session_starters,    10) || 0;

    return res.status(200).json({
        totals: {
            submissions,
            starters,
            completionRate: sessionStarters > 0 ? Math.min(100, Math.round((sessionSubmissions / sessionStarters) * 1000) / 10) : null,
            sessionSubmissions,
            sessionStarters,
        },
        daily: dailyRes.rows.map(r => ({
            day: r.day,
            submissions: parseInt(r.submissions, 10) || 0,
        })),
        forms: formsRes.rows.map(r => ({
            formId:         r.form_id,
            label:          humanizeFormLabel(r.form_id, r.provider),
            formAction:     r.form_action || null,
            submissions:    parseInt(r.submissions, 10) || 0,
            starters:       parseInt(r.starters, 10) || 0,
            // Consented visits only — the completion rate is computed from these
            sessionSubmissions: parseInt(r.session_submissions, 10) || 0,
            sessionStarters:    parseInt(r.session_starters, 10) || 0,
            anonymousSubmissions: parseInt(r.anonymous_submissions, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
            pageCount:      parseInt(r.page_count, 10) || 0,
            topPage:        r.top_page || null,
        })),
        topPages: topPagesRes.rows.map(r => ({
            page:        r.pathname,
            submissions: parseInt(r.submissions, 10) || 0,
        })),
        deviceBreakdown: deviceRes.rows.map(r => ({
            device:         r.device,
            started:        parseInt(r.started, 10) || 0,
            submitted:      parseInt(r.submitted, 10) || 0,
            errors:         parseInt(r.errors, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
            errorRate:      r.error_rate != null ? parseFloat(r.error_rate) : null,
        })),
        abandonment: abandonRes.rows.map(r => ({
            formId:           r.form_id,
            totalStarted:     parseInt(r.total_started, 10) || 0,
            abandonedSessions: parseInt(r.abandoned_sessions, 10) || 0,
            abandonmentRate:  r.abandonment_rate != null ? parseFloat(r.abandonment_rate) : null,
            topDropoutField:  r.top_dropout_field || null,
            avgFieldsTouched: r.avg_fields_touched != null ? parseFloat(r.avg_fields_touched) : null,
            totalFields:      r.total_fields != null ? parseInt(r.total_fields, 10) : null,
        })),
        formErrors: errorsRes.rows.map(r => ({
            formId:      r.form_id,
            formClass:   r.form_class || null,
            errorType:   r.error_type || 'validation',
            field:       r.field || null,
            fieldType:   r.field_type || null,
            reason:      r.reason || null,
            message:     r.message || null,
            messages:    parseInt(r.messages, 10) || 0,
            occurrences: parseInt(r.occurrences, 10) || 0,
        })),
        fieldErrors: fieldErrorsRes.rows.map(r => ({
            formId:        r.form_id,
            field:         r.field,
            errorSessions: parseInt(r.error_sessions, 10) || 0,
            totalErrors:   parseInt(r.total_errors, 10) || 0,
            dropoutSessions: parseInt(r.dropout_sessions, 10) || 0,
            blockingRate:  r.blocking_rate != null ? parseFloat(r.blocking_rate) : null,
        })),
        errorRecovery: recoveryRes.rows.map(r => ({
            formId:            r.form_id,
            errorSessions:     parseInt(r.error_sessions, 10) || 0,
            recoveredSessions: parseInt(r.recovered_sessions, 10) || 0,
            recoveryRate:      r.recovery_rate != null ? parseFloat(r.recovery_rate) : null,
        })),
        timeToComplete: timeRes.rows.map(r => ({
            formId:        r.form_id,
            sessions:      parseInt(r.sessions, 10) || 0,
            medianSeconds: r.median_seconds != null ? Number(r.median_seconds) : null,
            avgSeconds:    r.avg_seconds != null ? Number(r.avg_seconds) : null,
        })),
        stepProgress: stepRes.rows.map(r => ({
            formId:         r.form_id,
            step:           r.step,
            reached:        parseInt(r.reached, 10) || 0,
            completed:      parseInt(r.completed, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
        })),
        geoBreakdown: geoRes.rows.map(r => ({
            country:        r.country,
            submissions:    parseInt(r.submissions, 10) || 0,
            starters:       parseInt(r.starters, 10) || 0,
            errors:         parseInt(r.errors, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
        })),
        acqChannels: acqChannelRes.rows.map(r => ({
            source:         r.source,
            medium:         r.medium,
            campaign:       r.campaign,
            starters:       parseInt(r.starters, 10) || 0,
            submissions:    parseInt(r.submissions, 10) || 0,
            errors:         parseInt(r.errors, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
        })),
        acqReferrers: acqReferrerRes.rows.map(r => ({
            referrer:       r.referrer,
            starters:       parseInt(r.starters, 10) || 0,
            submissions:    parseInt(r.submissions, 10) || 0,
            errors:         parseInt(r.errors, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
        })),
        acqPages: acqPagesRes.rows.map(r => ({
            pathname:       r.pathname,
            starters:       parseInt(r.starters, 10) || 0,
            submissions:    parseInt(r.submissions, 10) || 0,
            errors:         parseInt(r.errors, 10) || 0,
            completionRate: r.completion_rate != null ? parseFloat(r.completion_rate) : null,
        })),
    });
}

export default withMembership(handler);
