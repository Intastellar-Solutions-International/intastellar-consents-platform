import { t } from "../../i18n/index.js";
import { GoogleLogo, MetaLogo, MicrosoftLogo, LinkedInLogo, OpenAILogo } from "../Reports/MarketingReport/PlatformLogos.js";

/*
 * One look per ad platform on the Ad platforms pages: its logo, its name and
 * its chart colour (AdPlatforms.css, --ap-*). Colours are checked with the
 * palette validator on the dark surface, all pairs: Google blue, Meta pink,
 * Microsoft amber; the rest share a neutral grey and are told apart by logo.
 */

export const PLATFORM_NAMES = {
    google_ads: "Google Ads",
    meta_ads: "Meta Ads",
    microsoft_ads: "Microsoft Ads",
    linkedin_ads: "LinkedIn Ads",
    openai_ads: "OpenAI Ads",
};
const LOGOS = { google_ads: GoogleLogo, meta_ads: MetaLogo, microsoft_ads: MicrosoftLogo, linkedin_ads: LinkedInLogo, openai_ads: OpenAILogo };
const TONES = { google_ads: "--google", meta_ads: "--meta", microsoft_ads: "--ms" };

export const platformName = (p) => PLATFORM_NAMES[p] || p;
/** CSS tone class for a platform's chart colour. */
export const platformTone = (p) => TONES[p] || "--other";

/** Colour key for charts. */
export function PlatformSwatch({ platform }) {
    return <span className={"ap-swatch " + platformTone(platform)} aria-hidden="true" />;
}

/** Logo + name; `swatch` adds the chart colour where the label keys a chart. */
export function PlatformLabel({ platform, swatch = false, short = false, children }) {
    const Logo = LOGOS[platform];
    const name = platformName(platform);
    return (
        <span className="ap-plabel">
            {swatch && <PlatformSwatch platform={platform} />}
            {Logo ? <span className="ap-plabel__logo" aria-hidden="true"><Logo /></span> : null}
            <span>{children ?? (short ? name.replace(/ Ads$/, "") : name)}</span>
        </span>
    );
}

/**
 * Header toggles, one logo button per connected platform: pressed = shown.
 * The last shown platform can't be switched off.
 */
export function PlatformFilter({ platforms, shown, onToggle }) {
    if (!platforms || platforms.length < 2) return null;
    return (
        <div className="ap-seg ap-pfilter" role="group" aria-label={t("Platforms")}>
                {platforms.map((p) => {
                    const on = shown.includes(p);
                    const Logo = LOGOS[p];
                    const last = on && shown.length === 1;
                    return (
                        <button
                            key={p} type="button" aria-pressed={on} disabled={last}
                            title={last ? t("At least one platform stays shown") : on ? t("Hide {platform}", { platform: platformName(p) }) : t("Show {platform}", { platform: platformName(p) })}
                            aria-label={platformName(p)}
                            onClick={() => onToggle(p)}
                        >
                            {Logo ? <span className="ap-plabel__logo" aria-hidden="true"><Logo /></span> : platformName(p).replace(/ Ads$/, "")}
                        </button>
                    );
                })}
        </div>
    );
}

/** The spend report with only the shown platforms (sync health stays complete). */
export function filterSpend(data, shown) {
    if (!data || !shown) return data;
    const keep = (p) => shown.includes(p);
    const pick = (obj) => obj && Object.fromEntries(Object.entries(obj).filter(([p]) => keep(p)));
    return {
        ...data,
        platforms: (data.platforms || []).filter((p) => keep(p.platform)),
        daily: (data.daily || []).map((d) => ({ ...d, byPlatform: pick(d.byPlatform) })),
        adLandings: pick(data.adLandings),
    };
}

/*
 * What the words on these pages mean, written for someone new to Intastellar
 * Analytics who may not own the site. "Yours" is always the same thing:
 * conversions Intastellar Analytics recorded from a platform's ad clicks.
 */
export const HINTS = {
    yours: () => t("Yours: conversions Intastellar Analytics recorded on this website from visitors who came through this platform's ads, within 7 days of the ad click. Intastellar Analytics can only link a conversion to an ad click when the visitor allowed ad cookies, so the real number can be higher."),
    claimed: () => t("Claimed: the conversions the ad platform (for example Google Ads) reports in its own account, counted its own way. That can include a longer time window, people who only saw an ad, and the platform's own estimates."),
    split: () => t("How the platform's claim breaks down. Matched: Intastellar Analytics recorded these too. Declined: visitors who said no to ad cookies. When they convert on the page they arrived on, Intastellar Analytics counts them by platform without identifying anyone; the rest is estimated from how many visitors accept ad cookies. Not tracked: the rest, which Intastellar Analytics never saw, such as purchases made on another website. View-through: counted by the platform after someone only saw an ad, without clicking."),
    cost: () => t("Platform: ad spend divided by the conversions the platform claims. Yours: ad spend divided by the conversions Intastellar Analytics recorded from the platform's ad clicks."),
    ratio: () => t("Claimed ÷ yours compares the platform's count with Intastellar Analytics'. 2× means the platform reports twice as many conversions as Intastellar Analytics recorded from its ad clicks. Up to 1.6× counts as holding up."),
    visits: () => t("Your visits: ad clicks that turned into a page view recorded by Intastellar Analytics on this website. Clicks where the page never finished loading, or where the tracking script was blocked, don't show up."),
};

/** An ⓘ that explains a term; opens on hover, keyboard focus or tap. */
export function Hint({ text }) {
    const [open, setOpen] = React.useState(false);
    const id = React.useId();
    return (
        <span className={"ap-hint" + (open ? " is-open" : "")} onMouseLeave={() => setOpen(false)}>
            <button
                type="button" className="ap-hint__btn" aria-label={t("What does this mean?")} aria-describedby={id} aria-expanded={open}
                onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
                onBlur={() => setOpen(false)}
                onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
            >ⓘ</button>
            <span id={id} role="tooltip" className="ap-hint__tip">{text}</span>
        </span>
    );
}
