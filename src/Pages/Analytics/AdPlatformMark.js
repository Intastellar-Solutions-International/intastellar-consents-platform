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
