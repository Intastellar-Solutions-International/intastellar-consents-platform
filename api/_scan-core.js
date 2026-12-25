/**
 * Shared scan engine — imported by pre-consent-scan.js (authenticated) and
 * cookie-banner-scan.js (public). Not exposed as a Vercel route (underscore prefix).
 */

import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { lookup } from "node:dns/promises";

// ── Tracker list ──────────────────────────────────────────────────────────────
export const TRACKERS = [
    // Analytics
    { domains: ["google-analytics.com", "analytics.google.com"], service: "Google Analytics",        category: "analytics"    },
    { domains: ["googletagmanager.com"],                          service: "Google Tag Manager",      category: "analytics"    },
    { domains: ["hotjar.com"],                                    service: "Hotjar",                  category: "analytics"    },
    { domains: ["amplitude.com"],                                 service: "Amplitude",               category: "analytics"    },
    { domains: ["mixpanel.com"],                                  service: "Mixpanel",                category: "analytics"    },
    { domains: ["segment.io", "segment.com", "cdn.segment.com"], service: "Segment",                 category: "analytics"    },
    { domains: ["fullstory.com", "fullstory.io"],                 service: "FullStory",               category: "analytics"    },
    { domains: ["clarity.ms"],                                    service: "Microsoft Clarity",       category: "analytics"    },
    { domains: ["mouseflow.com"],                                 service: "Mouseflow",               category: "analytics"    },
    { domains: ["heapanalytics.com"],                             service: "Heap",                    category: "analytics"    },
    { domains: ["logrocket.com", "lr-ingest.io"],                 service: "LogRocket",               category: "analytics"    },
    { domains: ["smartlook.com"],                                 service: "Smartlook",               category: "analytics"    },
    { domains: ["crazyegg.com"],                                  service: "Crazy Egg",               category: "analytics"    },
    { domains: ["kissmetrics.com"],                               service: "Kissmetrics",             category: "analytics"    },
    { domains: ["clicky.com"],                                    service: "Clicky",                  category: "analytics"    },
    { domains: ["matomo.cloud", "matomo.org"],                    service: "Matomo",                  category: "analytics"    },
    { domains: ["plausible.io"],                                  service: "Plausible",               category: "analytics"    },
    { domains: ["statcounter.com"],                               service: "StatCounter",             category: "analytics"    },
    { domains: ["analytics.ahrefs.com"],                         service: "Ahrefs Pte. Ltd.",         category: "analytics"    },
    { domains: ["seora.dk"],                                     service: "Seora",                    category: "analytics"    },
    { domains: ["sentry.io", "browser.sentry-cdn.com"],           service: "Sentry",                  category: "analytics"    },
    { domains: ["cloudflareinsights.com"],                        service: "Cloudflare Web Analytics", category: "analytics"   },
    { domains: ["nr-data.net", "js-agent.newrelic.com"],          service: "New Relic",               category: "analytics"    },
    { domains: ["fast.wistia.com", "wistia.net", "wistia.com"],  service: "Wistia",                  category: "analytics"    },
    { domains: ["optimizely.com"],                                service: "Optimizely",              category: "analytics"    },
    { domains: ["abtasty.com"],                                   service: "AB Tasty",                category: "analytics"    },
    { domains: ["kameleoon.com", "kameleoon.eu"],                 service: "Kameleoon",               category: "analytics"    },
    { domains: ["vwo.com", "visualwebsiteoptimizer.com", "wingify.com"], service: "VWO",         category: "analytics"    },
    { domains: ["app.posthog.com", "posthog.com", "eu.posthog.com"], service: "PostHog",           category: "analytics"    },
    { domains: ["datadoghq.com", "browser-intake-datadoghq.com"],   service: "Datadog",             category: "analytics"    },
    { domains: ["mc.yandex.ru", "mc.yandex.com", "yandex.ru"],      service: "Yandex Metrica",      category: "analytics"    },
    { domains: ["luckyorange.com", "luckyorange.net"],               service: "Lucky Orange",        category: "analytics"    },
    { domains: ["chartbeat.com", "chartbeat.net", "static.chartbeat.com"], service: "Chartbeat",   category: "analytics"    },
    { domains: ["woopra.com", "static.woopra.com"],                  service: "Woopra",             category: "analytics"    },
    { domains: ["inspectlet.com"],                                   service: "Inspectlet",          category: "analytics"    },
    { domains: ["bugsnag.com"],                                      service: "Bugsnag",             category: "analytics"    },
    { domains: ["rollbar.com"],                                      service: "Rollbar",             category: "analytics"    },
    { domains: ["stats.wp.com", "pixel.wp.com"],                    service: "Jetpack / WP.com Stats", category: "analytics" },
    { domains: ["cdn.pagesense.io", "pagesense.io"],                 service: "Zoho PageSense",      category: "analytics"    },

    // Advertising
    { domains: ["connect.facebook.net", "graph.facebook.com", "www.facebook.com", "facebook.com", "fbcdn.net"], service: "Facebook / Meta Pixel", category: "advertising"    },
    { domains: ["googleadservices.com", "googlesyndication.com", "google.com/pagead"], service: "Google Ads", category: "advertising" },
    { domains: ["doubleclick.net"],                                 service: "Google Marketing Platform", category: "advertising" },
    { domains: ["ads.linkedin.com", "snap.licdn.com"],           service: "LinkedIn Insight Tag",  category: "advertising"    },
    { domains: ["analytics.twitter.com", "static.ads-twitter.com", "ads.twitter.com"], service: "Twitter / X Pixel", category: "advertising" },
    { domains: ["tr.snapchat.com", "sc-static.net"],             service: "Snapchat Pixel",        category: "advertising"    },
    { domains: ["bat.bing.com", "bing.net", "c.bing.com", "bingads.com", "ads.microsoft.com", "sjs.microsoft.com"], service: "Microsoft Advertising", category: "advertising" },
    { domains: ["analytics.tiktok.com", "vm.tiktok.com"],        service: "TikTok Pixel",          category: "advertising"    },
    { domains: ["criteo.com", "criteo.net"],                      service: "Criteo",                category: "advertising"    },
    { domains: ["outbrain.com"],                                  service: "Outbrain",              category: "advertising"    },
    { domains: ["taboola.com"],                                   service: "Taboola",               category: "advertising"    },
    { domains: ["amazon-adsystem.com", "assoc-amazon.com"],      service: "Amazon Advertising",    category: "advertising"    },
    { domains: ["adsrvr.org", "thetradedesk.com"],               service: "The Trade Desk",        category: "advertising"    },
    { domains: ["rubiconproject.com"],                            service: "Magnite (Rubicon)",     category: "advertising"    },
    { domains: ["pubmatic.com"],                                  service: "PubMatic",              category: "advertising"    },
    { domains: ["openx.net", "openx.com"],                       service: "OpenX",                 category: "advertising"    },
    { domains: ["hs-analytics.net", "hs-scripts.com", "hubspot.com", "hubspot.net", "hsadspixel.net", "hubspotlinks.com", "leadin.com", "hscta.net", "hsleadflows.net", "try-hubspot.com", "hubspotusercontent-na1.net", "hubspotfeedback.com"], service: "HubSpot", category: "advertising" },
    { domains: ["pardot.com"],                                    service: "Salesforce Pardot",     category: "advertising"    },
    { domains: ["scorecardresearch.com"],                         service: "Comscore",              category: "advertising"    },
    { domains: ["adnxs.com", "xandr.com"],                       service: "Xandr / AppNexus",      category: "advertising"    },
    { domains: ["zemanta.com"],                                   service: "Zemanta",               category: "advertising"    },
    { domains: ["adform.net"],                                    service: "Adform",                category: "advertising"    },
    { domains: ["capterra.com", "capterra.co.uk", "capterra.fr", "capterra.de", "capterra.es", "capterra.it", "capterra.com.au", "capterra.ca"], service: "Capterra", category: "advertising" },
    { domains: ["trkn.us", "barometric.com"],                                                                     service: "Barometric",    category: "advertising"    },
    { domains: ["tapad.com"],                                                                                       service: "Tapad",         category: "advertising"    },
    { domains: ["mountain.com", "px.mountain.com", "dx.mountain.com", "gs.mountain.com"],                          service: "Mountain",       category: "advertising"    },
    { domains: ["greencolumnart.com"],                                                                              service: "LiveRamp",       category: "advertising"    },
    { domains: ["pdst.fm", "cdn.pdst.fm"],                                                                         service: "Podscribe",      category: "analytics"      },
    { domains: ["veritonic.com", "veritonicmetrics.com"],                                                           service: "Veritonic",      category: "analytics"      },
    { domains: ["impactradius-event.com", "impact.com", "sjv.io"],                                                  service: "Impact",         category: "advertising"    },
    { domains: ["byspotify.com", "pixels.spotify.com"],                                                             service: "Spotify Ads",    category: "advertising"    },
    { domains: ["tvsquared.com"],                                                                                   service: "TVSquared",      category: "analytics"      },
    { domains: ["s10h.io", "ssqt.io"],                                                                             service: "Sojern",         category: "advertising"    },
    { domains: ["contentsquare.net", "contentsquare.com"],                                                          service: "Contentsquare",  category: "analytics"      },
    { domains: ["ct.pinterest.com", "pinimg.com", "pinterest.com"], service: "Pinterest",          category: "advertising"    },
    { domains: ["alb.reddit.com", "redd.it", "redditstatic.com"], service: "Reddit Ads",           category: "advertising"    },
    { domains: ["list-manage.com", "chimpstatic.com", "mailchimp.com", "mailchimpapp.com"], service: "Mailchimp", category: "advertising" },
    { domains: ["klaviyo.com", "static.klaviyo.com"],             service: "Klaviyo",              category: "advertising"    },
    { domains: ["omnisnippet1.com", "omnisend.com"],              service: "Omnisend",             category: "advertising"    },
    { domains: ["activecampaign.com", "trackcmp.net"],            service: "ActiveCampaign",       category: "advertising"    },
    { domains: ["sendinblue.com", "brevo.com", "sibautomation.com"], service: "Brevo (Sendinblue)", category: "advertising"   },
    { domains: ["mailerlite.com", "assets.mailerlite.com"],       service: "MailerLite",           category: "advertising"    },
    { domains: ["drip.com", "getdrip.com"],                       service: "Drip",                 category: "advertising"    },
    { domains: ["convertkit.com", "convertkit-mail.com"],         service: "ConvertKit",           category: "advertising"    },
    { domains: ["getresponse.com"],                               service: "GetResponse",          category: "advertising"    },
    { domains: ["mc.sendgrid.net", "sendgrid.net"],               service: "SendGrid (Twilio)",    category: "advertising"    },
    { domains: ["demdex.net", "adobedc.net"],                     service: "Adobe Audience Manager", category: "advertising"  },
    { domains: ["assets.adobedtm.com", "adobedtm.com"],          service: "Adobe Experience Platform", category: "advertising"},
    { domains: ["sc.omtrdc.net", "2o7.net", "omtrdc.net"],          service: "Adobe Analytics",          category: "analytics"  },
    { domains: ["go.pardot.com", "salesforce.com", "sfdcopens.com"], service: "Salesforce",        category: "advertising"    },
    { domains: ["cdninstagram.com", "instagram.com"],             service: "Instagram (Meta)",     category: "advertising"    },
    { domains: ["go.g2.com", "g2.com"],                          service: "G2",                    category: "advertising"    },
    { domains: ["log.fc.yahoo.com", "analytics.yahoo.com", "sp.analytics.yahoo.com"], service: "Yahoo Advertising", category: "advertising" },
    { domains: ["marketo.net", "mktoresp.com", "mktdns.net", "mktossl.com"], service: "Adobe Marketo", category: "advertising" },
    { domains: ["openai.com", "oaiq.com", "chatgpt.com"],                   service: "OpenAI",         category: "advertising" },

    // Social widgets & review platforms
    { domains: ["platform.twitter.com", "syndication.twitter.com"], service: "Twitter / X Widgets", category: "social"       },
    { domains: ["platform.linkedin.com"],                         service: "LinkedIn Widgets",      category: "social"         },
    { domains: ["apis.google.com", "accounts.google.com"],       service: "Google Sign-In",        category: "functional"     },
    { domains: ["disqus.com", "disquscdn.com"],                   service: "Disqus",                category: "social"         },
    { domains: ["addthis.com"],                                   service: "AddThis",               category: "social"         },
    { domains: ["sharethis.com"],                                 service: "ShareThis",             category: "social"         },
    { domains: ["widget.trustpilot.com", "invitejs.trustpilot.com", "trustpilot.com"], service: "Trustpilot", category: "social" },
    { domains: ["static.ads-twitter.com", "t.co", "abs.twimg.com", "twimg.com"], service: "Twitter / X CDN", category: "social" },
    { domains: ["g.reviews.google.com", "business.google.com"],   service: "Google Reviews",       category: "social"         },

    // Fingerprinting
    { domains: ["fingerprintjs.com", "fpjs.io", "fingerprint.com"], service: "FingerprintJS",      category: "fingerprinting" },
    { domains: ["seon.io"],                                       service: "SEON",                  category: "fingerprinting" },

    // Functional / chat / video / payments
    { domains: ["widget.intercom.io", "intercom.io"],            service: "Intercom",              category: "functional"     },
    { domains: ["zendesk.com", "zdassets.com"],                  service: "Zendesk",               category: "functional"     },
    { domains: ["js.driftt.com", "drift.com"],                   service: "Drift",                 category: "functional"     },
    { domains: ["tawk.to"],                                       service: "Tawk.to",               category: "functional"     },
    { domains: ["crisp.chat"],                                    service: "Crisp",                 category: "functional"     },
    { domains: ["hscollectedforms.net", "hsforms.com", "hsforms.net", "usemessages.com", "hsappstatic.net", "hsstatic.net", "hubapi.com", "hs-sites.com"], service: "HubSpot", category: "functional" },
    { domains: ["secure.livechatinc.com", "cdn.livechatinc.com", "livechat.com", "livechatinc.com"], service: "LiveChat", category: "functional" },
    { domains: ["wchat.freshchat.com", "freshchat.com", "freshworks.com"], service: "Freshchat",   category: "functional"     },
    { domains: ["widget.tidio.co", "code.tidio.co", "tidio.com"], service: "Tidio",               category: "functional"     },
    { domains: ["embed.typeform.com", "form.typeform.com", "typeform.com"], service: "Typeform",    category: "functional"     },
    { domains: ["assets.calendly.com", "calendly.com"],          service: "Calendly",              category: "functional"     },
    { domains: ["youtube.com", "youtube-nocookie.com", "ytimg.com", "youtu.be"], service: "YouTube", category: "functional"  },
    { domains: ["player.vimeo.com", "vimeo.com", "vimeocdn.com"], service: "Vimeo",               category: "functional"     },
    { domains: ["js.stripe.com", "stripe.com", "stripe.network", "stripecdn.com"], service: "Stripe",              category: "functional"     },
    { domains: ["paypalobjects.com", "paypal.com"],               service: "PayPal",               category: "functional"     },
    { domains: ["recaptcha.net", "www.google.com/recaptcha"],    service: "Google reCAPTCHA",      category: "functional"     },
    { domains: ["cdn.weglot.com", "weglot.com"],                  service: "Weglot SAS",            category: "functional"     },
    { domains: ["gravatar.com"],                                   service: "Gravatar (Automattic)", category: "functional"     },
    { domains: ["philips-hue.com", "meethue.com"],                service: "Philips Hue (Signify)", category: "functional"     },
    { domains: ["w.org", "wordpress.org", "wordpress.com"],       service: "WordPress (Automattic)", category: "functional"    },
    { domains: ["server.arcgisonline.com", "arcgisonline.com", "arcgis.com"], service: "ArcGIS Online (Esri)", category: "functional" },
    { domains: ["cdn.shopify.com", "shopify.com", "shopifycdn.com", "myshopify.com"], service: "Shopify",  category: "functional" },
    { domains: ["wix.com", "wixstatic.com", "parastorage.com", "wixapps.net", "wix-code.com"], service: "Wix", category: "functional" },
    { domains: ["help.helpscout.net", "beacon-v2.helpscout.net", "helpscout.net", "helpscout.com"], service: "Help Scout", category: "functional" },
    { domains: ["config.gorgias.io", "gorgias.io", "gorgias.com"], service: "Gorgias",             category: "functional"     },
    { domains: ["widget.surveymonkey.com", "surveymonkey.com"],   service: "SurveyMonkey",         category: "functional"     },
    { domains: ["delighted.com"],                                  service: "Delighted",            category: "functional"     },
    { domains: ["app.sumo.com", "sumo.com", "sumome.com"],        service: "Sumo",                 category: "functional"     },
    { domains: ["privy.com"],                                      service: "Privy",                category: "functional"     },
    { domains: ["wisepops.com"],                                   service: "Wisepops",             category: "functional"     },
    { domains: ["gstatic.com"],                                    service: "Google Static Assets", category: "functional"     },

    // CDN / fonts / infrastructure
    { domains: ["fonts.googleapis.com", "fonts.gstatic.com"],    service: "Google Fonts",          category: "cdn"            },
    { domains: ["ajax.googleapis.com"],                           service: "Google CDN",            category: "cdn"            },
    { domains: ["cdn.jsdelivr.net"],                              service: "jsDelivr CDN",          category: "cdn"            },
    { domains: ["cdnjs.cloudflare.com", "cloudflare.com"],       service: "Cloudflare CDN",        category: "cdn"            },
    { domains: ["cloudfront.net"],                                service: "AWS CloudFront",        category: "cdn"            },
    { domains: ["fastly.net", "fastly.com"],                      service: "Fastly CDN",            category: "cdn"            },
    { domains: ["akamaihd.net", "akamaized.net", "edgekey.net"], service: "Akamai CDN",            category: "cdn"            },
    { domains: ["unpkg.com"],                                     service: "unpkg CDN",             category: "cdn"            },
    { domains: ["bootstrapcdn.com", "stackpath.bootstrapcdn.com"], service: "Bootstrap CDN",       category: "cdn"            },
    { domains: ["code.jquery.com"],                               service: "jQuery CDN",            category: "cdn"            },
    { domains: ["google.com", "google.de"],                       service: "Google Inc.",           category: "analytics"      },

    // Third-party CMP platforms
    { domains: ["cdn.cookielaw.org", "optanon.blob.core.windows.net", "onetrust.com", "cookielaw.org"], service: "OneTrust", category: "cmp" },
    { domains: ["consent.cookiebot.com", "cookiebot.com"],        service: "Cookiebot",             category: "cmp"           },
    { domains: ["app.usercentrics.eu", "privacy-proxy.usercentrics.eu", "usercentrics.eu"], service: "Usercentrics", category: "cmp" },
    { domains: ["policy.app.cookieinformation.com", "cookieinformation.com"], service: "Cookie Information", category: "cmp" },
    { domains: ["cdn.consentmanager.net", "consentmanager.net"],  service: "Consentmanager",        category: "cmp"           },
    { domains: ["hs-banner.com"],                                 service: "HubSpot Cookie Banner", category: "cmp"           },
    { domains: ["cs.iubenda.com", "cdn.iubenda.com", "iubenda.com"], service: "iubenda",          category: "cmp"            },
    { domains: ["axeptio.eu"],                                    service: "Axeptio",              category: "cmp"            },
    { domains: ["cookiefirst.com"],                               service: "CookieFirst",          category: "cmp"            },
    { domains: ["app.termly.io", "termly.io"],                   service: "Termly",               category: "cmp"            },
    { domains: ["sdk.privacy-center.org", "didomi.io"],          service: "Didomi",               category: "cmp"            },
    { domains: ["cmp.quantcast.com", "quantcast.mgr.consensu.org", "quantcast.com"], service: "Quantcast Choice", category: "cmp" },
    { domains: ["cookiehub.com"],                                 service: "CookieHub",            category: "cmp"            },
    // Own analytics infrastructure — must appear before the CMP entry so the
    // analytics subdomain is classified as "analytics" rather than "cmp".
    { domains: ["analytics.consentsmanagement.com", "analytics.intastellarconsents.com", "analytics.intastellar-consents.com"], service: "Intastellar Analytics", category: "analytics" },
    // Own CMP infrastructure — not a third-party transfer
    // Intastellar Shield (form spam protection, no cookies). Before Intastellar
    // Consents: its "cdn.intastellar.eu" would otherwise claim this subdomain.
    { domains: ["shield.cdn.intastellar.eu"], service: "Intastellar Shield", category: "security" },
    // Intastellar Accounts: sign-in and account APIs (apis., my., www.intastellaraccounts.com)
    { domains: ["intastellaraccounts.com"], service: "Intastellar Accounts", category: "functional" },
    { domains: ["cdn.intastellar.eu", "consents.cdn.intastellarsolutions.com", "intastellarsolutions.com", "consentsmanagement.com", "www.consentsmanagement.com", "intastellar-consents.com", "www.intastellar-consents.com", "intastellarconsents.com", "www.intastellarconsents.com"], service: "Intastellar Consents", category: "cmp" },
];

// ── Service metadata ──────────────────────────────────────────────────────────
export const DATA_COUNTRIES = {
    // Analytics
    "Google Analytics": "US", "Google Tag Manager": "US",
    "Hotjar": "MT", "Amplitude": "US", "Mixpanel": "US",
    "Segment": "US", "FullStory": "US", "Microsoft Clarity": "US",
    "Mouseflow": "DK", "Heap": "US", "LogRocket": "US",
    "Smartlook": "CZ", "Crazy Egg": "US", "Kissmetrics": "US",
    "Clicky": "US", "Matomo": "LU", "Plausible": "EE", "StatCounter": "IE",
    "Sentry": "US", "Cloudflare Web Analytics": "US", "New Relic": "US",
    "Wistia": "US", "Optimizely": "US", "AB Tasty": "FR",
    "Kameleoon": "FR", "VWO": "US",
    "PostHog": "US", "Datadog": "US", "Yandex Metrica": "RU",
    "Lucky Orange": "US", "Chartbeat": "US", "Woopra": "US", "GitHub": "US", "Inspectlet": "US", "Bugsnag": "GB", "Rollbar": "US",
    "Jetpack / WP.com Stats": "US", "Zoho PageSense": "US",
    // Advertising
    "Facebook / Meta Pixel": "US", "Google Ads": "US",
    "LinkedIn Insight Tag": "US", "Twitter / X Pixel": "US",
    "Snapchat Pixel": "US", "Microsoft Advertising": "US",
    "TikTok Pixel": "US", "Criteo": "FR",
    "Outbrain": "US", "Taboola": "US", "Amazon Advertising": "US",
    "The Trade Desk": "US", "Magnite (Rubicon)": "US", "PubMatic": "US",
    "OpenX": "US", "HubSpot": "US", "Salesforce Pardot": "US",
    "Comscore": "US", "Xandr / AppNexus": "US", "Zemanta": "US",
    "Adform": "DK", "Capterra": "US", "Barometric": "US", "Tapad": "US", "Mountain": "US",
    "LiveRamp": "US", "Podscribe": "US", "Veritonic": "US", "Impact": "US",
    "Spotify Ads": "US", "TVSquared": "US", "Sojern": "US", "Contentsquare": "FR", "Pinterest": "US",
    "Reddit Ads": "US", "Mailchimp": "US", "Klaviyo": "US", "Omnisend": "US",
    "G2": "US", "Yahoo Advertising": "US", "Adobe Analytics": "US", "Apple": "US",
    "Adobe Marketo": "US",
    "ActiveCampaign": "US", "Brevo (Sendinblue)": "FR", "MailerLite": "US",
    "Drip": "US", "ConvertKit": "US", "GetResponse": "PL",
    "SendGrid (Twilio)": "US", "Adobe Audience Manager": "US",
    "Adobe Experience Platform": "US", "Salesforce": "US",
    "Instagram (Meta)": "US",
    // Social
    "Twitter / X Widgets": "US", "LinkedIn Widgets": "US",
    "Google Sign-In": "US", "Disqus": "US", "AddThis": "US", "ShareThis": "US",
    "Trustpilot": "DK", "Twitter / X CDN": "US", "Google Reviews": "US",
    // Fingerprinting
    "FingerprintJS": "US", "SEON": "HU",
    // Functional
    "Intercom": "US", "Zendesk": "US", "Drift": "US", "Tawk.to": "US", "Crisp": "FR",
    "LiveChat": "PL", "Freshchat": "US", "Tidio": "US",
    "Typeform": "ES", "Calendly": "US",
    "YouTube": "US", "Vimeo": "US",
    "Stripe": "US", "PayPal": "US", "Google reCAPTCHA": "US",
    "Gravatar (Automattic)": "US", "WordPress (Automattic)": "US",
    "Weglot SAS": "FR", "ArcGIS Online (Esri)": "US",
    "Philips Hue (Signify)": "NL",
    "Shopify": "CA", "Wix": "IL", "Help Scout": "US", "Gorgias": "US",
    "SurveyMonkey": "US", "Delighted": "US", "Sumo": "US",
    "Privy": "US", "Wisepops": "FR", "Google Static Assets": "US",
    // CDN / fonts
    "Google Fonts": "US", "Google CDN": "US", "jsDelivr CDN": "BE", "Cloudflare CDN": "US",
    "AWS CloudFront": "US", "Fastly CDN": "US", "Akamai CDN": "US",
    "unpkg CDN": "US", "Bootstrap CDN": "US", "jQuery CDN": "US",
    // CMP
    "OneTrust": "US", "Cookiebot": "DK", "Usercentrics": "DE",
    "Cookie Information": "DK", "Consentmanager": "DE", "HubSpot Cookie Banner": "US",
    "iubenda": "IT", "Axeptio": "FR", "CookieFirst": "NL",
    "Termly": "US", "Didomi": "FR", "Quantcast Choice": "US", "CookieHub": "IS",
    "Intastellar Analytics": "DK",
    "Seora": "DK",
    "Intastellar Consents": "DK",
    "Intastellar Shield": "DK",
    "Intastellar Accounts": "DK",
};

export const DATA_REGIONS = {
    // Analytics
    "Google Analytics":   "non-eu", "Google Tag Manager":        "non-eu",
    "Hotjar":             "eu",     "Amplitude":                 "non-eu",
    "Mixpanel":           "non-eu", "Segment":                   "non-eu",
    "FullStory":          "non-eu", "Microsoft Clarity":         "non-eu",
    "Mouseflow":          "eu",     "Heap":                      "non-eu",
    "LogRocket":          "non-eu", "Smartlook":                 "eu",
    "Crazy Egg":          "non-eu", "Kissmetrics":               "non-eu",
    "Clicky":             "non-eu", "Matomo":                    "eu",
    "Plausible":          "eu",     "StatCounter":               "eu",
    "Sentry":             "non-eu", "Cloudflare Web Analytics":  "non-eu",
    "New Relic":          "non-eu", "Wistia":                    "non-eu",
    "Optimizely":         "non-eu", "AB Tasty":                  "eu",
    "Kameleoon":          "eu",     "VWO":                       "non-eu",
    // Advertising
    "Facebook / Meta Pixel":  "non-eu", "Google Ads":            "non-eu",
    "LinkedIn Insight Tag":   "non-eu", "Twitter / X Pixel":     "non-eu",
    "Snapchat Pixel":         "non-eu", "Microsoft Advertising":  "non-eu",
    "TikTok Pixel":           "non-eu", "Criteo":                 "eu",
    "Outbrain":               "non-eu", "Taboola":                "non-eu",
    "Amazon Advertising":     "non-eu", "The Trade Desk":         "non-eu",
    "Magnite (Rubicon)":      "non-eu", "PubMatic":               "non-eu",
    "OpenX":                  "non-eu", "HubSpot":                "non-eu",
    "Salesforce Pardot":      "non-eu", "Comscore":               "non-eu",
    "Xandr / AppNexus":       "non-eu", "Zemanta":                "non-eu",
    "Adform":                 "eu",     "Capterra":               "non-eu",
    "Barometric": "non-eu", "Tapad": "non-eu", "Mountain": "non-eu", "LiveRamp": "non-eu",
    "Podscribe": "non-eu", "Veritonic": "non-eu", "Impact": "non-eu",
    "Spotify Ads": "non-eu", "TVSquared": "non-eu", "Sojern": "non-eu", "Contentsquare": "eu",
    "Pinterest":              "non-eu", "Reddit Ads":             "non-eu",
    "Mailchimp":              "non-eu", "Klaviyo":                "non-eu", "Omnisend": "non-eu",
    "G2":                     "non-eu", "Yahoo Advertising":      "non-eu",
    "Adobe Analytics":        "non-eu", "Apple": "non-eu",
    "Adobe Marketo":          "non-eu",
    "ActiveCampaign": "non-eu", "Brevo (Sendinblue)": "eu",  "MailerLite":  "non-eu",
    "Drip":           "non-eu", "ConvertKit":         "non-eu", "GetResponse": "eu",
    "SendGrid (Twilio)": "non-eu", "Adobe Audience Manager": "non-eu",
    "Adobe Experience Platform": "non-eu", "Salesforce": "non-eu",
    "Instagram (Meta)": "non-eu",
    // Social
    "Twitter / X Widgets": "non-eu", "LinkedIn Widgets": "non-eu",
    "Google Sign-In":      "non-eu", "Disqus":           "non-eu",
    "AddThis":             "non-eu", "ShareThis":        "non-eu",
    "Trustpilot":          "eu",     "Twitter / X CDN":  "non-eu",
    "Google Reviews":      "non-eu",
    // Analytics (new)
    "PostHog": "non-eu", "Datadog": "non-eu", "Yandex Metrica": "non-eu",
    "Lucky Orange": "non-eu", "Chartbeat": "non-eu", "Woopra": "non-eu", "GitHub": "non-eu", "Inspectlet": "non-eu", "Bugsnag": "non-eu",
    "Rollbar": "non-eu", "Jetpack / WP.com Stats": "non-eu", "Zoho PageSense": "non-eu",
    // Fingerprinting
    "FingerprintJS": "non-eu", "SEON": "eu",
    // Functional
    "Intercom":        "non-eu", "Zendesk":        "non-eu",
    "Drift":           "non-eu", "Tawk.to":        "non-eu",
    "Crisp":           "eu",     "LiveChat":       "eu",
    "Freshchat":       "non-eu", "Tidio":          "non-eu",
    "Typeform":        "eu",     "Calendly":       "non-eu",
    "YouTube":         "non-eu", "Vimeo":          "non-eu",
    "Stripe":          "non-eu", "PayPal":         "non-eu",
    "Google reCAPTCHA": "non-eu",
    "Gravatar (Automattic)":  "non-eu", "WordPress (Automattic)":  "non-eu",
    "Weglot SAS":             "eu",     "ArcGIS Online (Esri)":    "non-eu",
    "Philips Hue (Signify)":  "eu",
    "Shopify":         "non-eu", "Wix":            "non-eu", "Help Scout":     "non-eu", "Gorgias":    "non-eu",
    "SurveyMonkey":    "non-eu", "Delighted":      "non-eu", "Sumo":       "non-eu",
    "Privy":           "non-eu", "Wisepops":       "eu",     "Google Static Assets": "non-eu",
    // CDN / fonts
    "Google Fonts": "non-eu", "Google CDN": "non-eu",
    "jsDelivr CDN": "eu",     "Cloudflare CDN": "non-eu",
    "AWS CloudFront": "non-eu", "Fastly CDN": "non-eu", "Akamai CDN": "non-eu",
    "unpkg CDN": "non-eu", "Bootstrap CDN": "non-eu", "jQuery CDN": "non-eu",
    // CMP
    "OneTrust":             "non-eu", "Cookiebot":         "eu",
    "Usercentrics":         "eu",     "Cookie Information": "eu",
    "Consentmanager":       "eu",     "HubSpot Cookie Banner": "non-eu",
    "iubenda": "eu", "Axeptio": "eu", "CookieFirst": "eu",
    "Termly": "non-eu", "Didomi": "eu", "Quantcast Choice": "non-eu", "CookieHub": "eu",
    "Intastellar Analytics": "eu",
    "Seora": "eu",
    "Intastellar Consents": "eu",
    "Intastellar Shield": "eu",
    "Intastellar Accounts": "eu",
};

// ── Per-vendor enrichment metadata ────────────────────────────────────────────
// transferMechanism values:
//   "EEA"                        — vendor is in the EEA, no transfer
//   "Adequacy Decision"          — vendor's country has EU adequacy decision
//   "EU-US Data Privacy Framework" — US vendor certified under the EU-US DPF
//   "Standard Contractual Clauses" — fallback transfer mechanism
export const VENDOR_META = {
    // Analytics
    "Google Analytics":   { description: "Web analytics service tracking traffic and user behaviour", privacyUrl: "https://policies.google.com/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Google Tag Manager": { description: "Tag management system for deploying marketing and analytics scripts", privacyUrl: "https://policies.google.com/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Hotjar":             { description: "Heatmaps, session recordings and user feedback tools", privacyUrl: "https://www.hotjar.com/legal/policies/privacy/", legalBasis: "consent", transferMechanism: "EEA" },
    "Amplitude":          { description: "Product analytics platform for tracking user journeys", privacyUrl: "https://amplitude.com/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Mixpanel":           { description: "Event-based product analytics platform", privacyUrl: "https://mixpanel.com/legal/privacy-policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Segment":            { description: "Customer data platform that collects and routes analytics events", privacyUrl: "https://www.twilio.com/en-us/legal/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "FullStory":          { description: "Digital experience analytics with session replay", privacyUrl: "https://www.fullstory.com/legal/privacy-policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Microsoft Clarity":  { description: "Free heatmap and session recording tool by Microsoft", privacyUrl: "https://privacy.microsoft.com/privacystatement", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Mouseflow":          { description: "Session replay, heatmaps and funnel analytics", privacyUrl: "https://mouseflow.com/privacy/", legalBasis: "consent", transferMechanism: "EEA" },
    "Heap":               { description: "Automatic event capture analytics platform", privacyUrl: "https://heap.io/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "LogRocket":          { description: "Session replay and frontend monitoring platform", privacyUrl: "https://logrocket.com/privacy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Smartlook":          { description: "Session recordings and event tracking analytics", privacyUrl: "https://www.smartlook.com/privacy-policy/", legalBasis: "consent", transferMechanism: "EEA" },
    "Crazy Egg":          { description: "Heatmap and A/B testing tool", privacyUrl: "https://www.crazyegg.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Matomo":             { description: "Open-source privacy-friendly web analytics platform", privacyUrl: "https://matomo.org/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Plausible":          { description: "Lightweight privacy-first web analytics", privacyUrl: "https://plausible.io/privacy", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Sentry":             { description: "Application error tracking and performance monitoring", privacyUrl: "https://sentry.io/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Cloudflare Web Analytics": { description: "Privacy-first web analytics from Cloudflare", privacyUrl: "https://www.cloudflare.com/privacypolicy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "New Relic":          { description: "Observability platform for application performance monitoring", privacyUrl: "https://newrelic.com/termsandconditions/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Wistia":             { description: "Video hosting and analytics platform for businesses", privacyUrl: "https://wistia.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Optimizely":         { description: "A/B testing and experimentation platform", privacyUrl: "https://www.optimizely.com/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "AB Tasty":           { description: "A/B testing, personalisation and feature management", privacyUrl: "https://www.abtasty.com/privacy-policy/", legalBasis: "consent", transferMechanism: "EEA" },
    "Kameleoon":          { description: "AI-powered A/B testing and personalisation platform", privacyUrl: "https://www.kameleoon.com/en/privacy-policy", legalBasis: "consent", transferMechanism: "EEA" },
    "VWO":                { description: "Visual website optimiser — A/B testing and conversion optimisation", privacyUrl: "https://vwo.com/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "PostHog":            { description: "Open-source product analytics, session replay and feature flags", privacyUrl: "https://posthog.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Datadog":            { description: "Cloud monitoring and analytics platform", privacyUrl: "https://www.datadoghq.com/legal/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Yandex Metrica":     { description: "Web analytics service by Yandex with session replay", privacyUrl: "https://yandex.com/legal/privacy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Lucky Orange":       { description: "Conversion optimisation with heatmaps and session recordings", privacyUrl: "https://www.luckyorange.com/privacy.php", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Chartbeat":          { description: "Real-time content analytics platform for publishers and media companies", privacyUrl: "https://chartbeat.com/privacy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Woopra":             { description: "Customer analytics platform tracking user journeys across website and app touchpoints", privacyUrl: "https://www.woopra.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "GitHub":             { description: "Software development and version control platform; sets analytics cookies on github.com", privacyUrl: "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Bugsnag":            { description: "Application error monitoring and crash reporting", privacyUrl: "https://smartbear.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Rollbar":            { description: "Real-time error tracking and debugging platform", privacyUrl: "https://rollbar.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Jetpack / WP.com Stats": { description: "WordPress.com site statistics and performance tools", privacyUrl: "https://automattic.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Ahrefs Pte. Ltd.":   { description: "SEO analytics platform", privacyUrl: "https://ahrefs.com/legal/privacy-policy", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Seora":              { description: "AI-powered marketing automation platform trained on your own content", privacyUrl: "https://seora.dk/privatliv", legalBasis: "consent", transferMechanism: "EEA" },
    "Inspectlet":         { description: "Session recording and heatmap analytics", privacyUrl: "https://www.inspectlet.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "StatCounter":        { description: "Web analytics and visitor tracking service", privacyUrl: "https://statcounter.com/privacy/", legalBasis: "consent", transferMechanism: "EEA" },
    "Zoho PageSense":     { description: "Conversion optimisation and personalisation platform by Zoho", privacyUrl: "https://www.zoho.com/privacy.html", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    // Advertising
    "Facebook / Meta Pixel": { description: "Conversion tracking and audience targeting pixel for Meta platforms", privacyUrl: "https://www.facebook.com/privacy/policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Instagram (Meta)":   { description: "Social media content and advertising platform by Meta", privacyUrl: "https://www.facebook.com/privacy/policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Google Ads":         { description: "Conversion tracking and remarketing for Google advertising", privacyUrl: "https://policies.google.com/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "LinkedIn Insight Tag": { description: "Conversion tracking and audience insights for LinkedIn ads", privacyUrl: "https://www.linkedin.com/legal/privacy-policy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Twitter / X Pixel":  { description: "Conversion tracking pixel for Twitter/X advertising", privacyUrl: "https://twitter.com/en/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Snapchat Pixel":     { description: "Conversion tracking pixel for Snapchat advertising", privacyUrl: "https://snap.com/en-US/privacy/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Microsoft Advertising": { description: "Conversion tracking and remarketing for Microsoft/Bing ads", privacyUrl: "https://privacy.microsoft.com/privacystatement", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "TikTok Pixel":       { description: "Conversion tracking pixel for TikTok advertising", privacyUrl: "https://www.tiktok.com/legal/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Pinterest":          { description: "Visual discovery and advertising platform", privacyUrl: "https://policy.pinterest.com/privacy-policy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "HubSpot":            { description: "CRM, marketing automation and analytics platform", privacyUrl: "https://legal.hubspot.com/privacy-policy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Mailchimp":          { description: "Email marketing and marketing automation platform", privacyUrl: "https://www.intuit.com/privacy/statement/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Klaviyo":            { description: "Email and SMS marketing automation platform for e-commerce", privacyUrl: "https://www.klaviyo.com/legal/privacy-notice", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Omnisend":           { description: "Email and SMS marketing automation for e-commerce", privacyUrl: "https://www.omnisend.com/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "ActiveCampaign":     { description: "Email marketing and CRM automation platform", privacyUrl: "https://www.activecampaign.com/privacy-policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Brevo (Sendinblue)": { description: "Email, SMS and CRM marketing platform", privacyUrl: "https://www.brevo.com/legal/privacypolicy/", legalBasis: "consent", transferMechanism: "EEA" },
    "MailerLite":         { description: "Email marketing platform with automation and landing pages", privacyUrl: "https://www.mailerlite.com/legal/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Drip":               { description: "E-commerce CRM and email marketing automation", privacyUrl: "https://www.drip.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "ConvertKit":         { description: "Email marketing platform for creators and bloggers", privacyUrl: "https://convertkit.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "GetResponse":        { description: "Email marketing and online campaign management platform", privacyUrl: "https://www.getresponse.com/legal/privacy", legalBasis: "consent", transferMechanism: "EEA" },
    "SendGrid (Twilio)":  { description: "Transactional and marketing email delivery service", privacyUrl: "https://www.twilio.com/en-us/legal/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Adobe Audience Manager": { description: "Data management platform for audience segmentation and targeting", privacyUrl: "https://www.adobe.com/privacy.html", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Adobe Experience Platform": { description: "Adobe tag management and analytics deployment system", privacyUrl: "https://www.adobe.com/privacy.html", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Adobe Analytics":     { description: "Web analytics platform for tracking visitor behaviour, campaign performance and conversion funnels", privacyUrl: "https://www.adobe.com/privacy/analytics.html", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Apple":               { description: "First-party cookies set by Apple Inc. for store geo-routing, marketing attribution and session management", privacyUrl: "https://www.apple.com/legal/privacy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Adobe Marketo":      { description: "B2B marketing automation and lead management platform", privacyUrl: "https://www.adobe.com/privacy.html", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Salesforce":         { description: "CRM and marketing cloud platform", privacyUrl: "https://www.salesforce.com/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Salesforce Pardot":  { description: "B2B marketing automation platform by Salesforce", privacyUrl: "https://www.salesforce.com/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Outbrain":           { description: "Native advertising and content discovery network", privacyUrl: "https://www.outbrain.com/privacy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Taboola":            { description: "Content recommendation and native advertising network", privacyUrl: "https://www.taboola.com/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Criteo":             { description: "Retargeting and performance display advertising platform", privacyUrl: "https://www.criteo.com/privacy/", legalBasis: "consent", transferMechanism: "EEA" },
    "The Trade Desk":     { description: "Demand-side programmatic advertising platform", privacyUrl: "https://www.thetradedesk.com/us/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
        "Barometric":    { description: "Cross-device programmatic advertising and attribution platform", privacyUrl: "https://barometric.com/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Tapad":         { description: "Cross-device advertising identity resolution platform", privacyUrl: "https://www.tapad.com/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Mountain":      { description: "Programmatic advertising demand-side platform", privacyUrl: "https://mountain.com/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "LiveRamp":      { description: "Data connectivity and identity resolution platform", privacyUrl: "https://liveramp.com/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Podscribe":     { description: "Podcast attribution and analytics measurement platform", privacyUrl: "https://podscribe.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Veritonic":     { description: "Audio analytics and advertising effectiveness measurement platform", privacyUrl: "https://www.veritonic.com/privacy-policy", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Impact":        { description: "Partnership and affiliate marketing automation platform", privacyUrl: "https://impact.com/privacy-policy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Spotify Ads":   { description: "Digital audio and podcast advertising platform by Spotify", privacyUrl: "https://www.spotify.com/legal/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "TVSquared":     { description: "Cross-media TV and streaming advertising measurement platform (now Innovid)", privacyUrl: "https://www.innovid.com/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Sojern":        { description: "Travel intent data and programmatic advertising platform", privacyUrl: "https://www.sojern.com/privacy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Contentsquare": { description: "Digital experience analytics, session recording and heatmap platform", privacyUrl: "https://contentsquare.com/privacy-center/privacy-notice/", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Adform":             { description: "European ad tech platform for programmatic advertising", privacyUrl: "https://site.adform.com/privacy-center/overview/", legalBasis: "consent", transferMechanism: "EEA" },
    "Xandr / AppNexus":   { description: "Programmatic advertising marketplace by Microsoft", privacyUrl: "https://www.xandr.com/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Amazon Advertising": { description: "Advertising solutions and DSP by Amazon", privacyUrl: "https://www.amazon.com/gp/help/customer/display.html?nodeId=468496", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Yahoo Advertising":  { description: "Display and search advertising platform by Yahoo", privacyUrl: "https://legal.yahoo.com/us/en/yahoo/privacy/index.html", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "FingerprintJS":      { description: "Browser fingerprinting for fraud detection and visitor identification", privacyUrl: "https://fingerprint.com/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "SEON":               { description: "Fraud prevention using device fingerprinting and behavioural analysis", privacyUrl: "https://seon.io/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    // Social
    "Twitter / X Widgets": { description: "Embedded tweets and social sharing widgets", privacyUrl: "https://twitter.com/en/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "LinkedIn Widgets":   { description: "Embedded LinkedIn sharing and follow buttons", privacyUrl: "https://www.linkedin.com/legal/privacy-policy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Google Sign-In":     { description: "OAuth-based sign-in using Google accounts", privacyUrl: "https://policies.google.com/privacy", legalBasis: "contract", transferMechanism: "EU-US Data Privacy Framework" },
    "Trustpilot":         { description: "Customer review and rating platform", privacyUrl: "https://legal.trustpilot.com/end-user-privacy-terms", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Disqus":             { description: "Third-party comment hosting and community platform", privacyUrl: "https://disqus.com/privacy-policy/", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    // Functional
    "Intercom":           { description: "Customer messaging and support chat platform", privacyUrl: "https://www.intercom.com/legal/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Zendesk":            { description: "Customer service and support ticketing platform", privacyUrl: "https://www.zendesk.com/company/agreements-and-terms/privacy-notice/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Drift":              { description: "Conversational marketing and live chat platform", privacyUrl: "https://www.drift.com/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Tawk.to":            { description: "Free live chat widget for websites", privacyUrl: "https://www.tawk.to/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Crisp":              { description: "Customer messaging platform with live chat and chatbot", privacyUrl: "https://crisp.chat/en/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "LiveChat":           { description: "Live chat customer support software", privacyUrl: "https://www.livechat.com/legal/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Freshchat":          { description: "Messaging and customer support software by Freshworks", privacyUrl: "https://www.freshworks.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Tidio":              { description: "Live chat and chatbot platform for customer service", privacyUrl: "https://www.tidio.com/privacy-policy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Typeform":           { description: "Interactive form and survey builder", privacyUrl: "https://www.typeform.com/help/a/typeforms-privacy-policy-360029273192/", legalBasis: "contract", transferMechanism: "EEA" },
    "Calendly":           { description: "Appointment scheduling and booking platform", privacyUrl: "https://calendly.com/privacy", legalBasis: "contract", transferMechanism: "EU-US Data Privacy Framework" },
    "YouTube":            { description: "Video hosting and streaming platform by Google", privacyUrl: "https://policies.google.com/privacy", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Vimeo":              { description: "Professional video hosting and sharing platform", privacyUrl: "https://vimeo.com/privacy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
    "Stripe":             { description: "Online payment processing and infrastructure platform", privacyUrl: "https://stripe.com/privacy", legalBasis: "contract", transferMechanism: "EU-US Data Privacy Framework" },
    "PayPal":             { description: "Online payment platform and digital wallet service", privacyUrl: "https://www.paypal.com/webapps/mpp/ua/privacy-full", legalBasis: "contract", transferMechanism: "EU-US Data Privacy Framework" },
    "Google reCAPTCHA":   { description: "Bot detection and spam prevention service by Google", privacyUrl: "https://policies.google.com/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Weglot SAS":         { description: "Automated website translation and multilingual SEO service", privacyUrl: "https://weglot.com/privacy/", legalBasis: "contract", transferMechanism: "EEA" },
    "Gravatar (Automattic)": { description: "Globally recognised avatar service linked to email addresses", privacyUrl: "https://automattic.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "WordPress (Automattic)": { description: "Content management system assets and APIs by Automattic", privacyUrl: "https://automattic.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Shopify":            { description: "E-commerce platform hosting storefront and checkout scripts", privacyUrl: "https://www.shopify.com/legal/privacy", legalBasis: "contract", transferMechanism: "Adequacy Decision" },
    "Wix":                { description: "Cloud website builder platform; serves static assets, scripts, and internal analytics for Wix-hosted sites", privacyUrl: "https://www.wix.com/about/privacy", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Help Scout":         { description: "Customer support and help desk platform", privacyUrl: "https://www.helpscout.com/company/legal/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Gorgias":            { description: "E-commerce helpdesk and customer support platform", privacyUrl: "https://www.gorgias.com/privacy-policy", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "SurveyMonkey":       { description: "Online survey and questionnaire platform", privacyUrl: "https://www.surveymonkey.com/mp/legal/privacy/", legalBasis: "consent", transferMechanism: "EU-US Data Privacy Framework" },
    "Philips Hue (Signify)": { description: "Smart lighting control and integration scripts by Signify", privacyUrl: "https://www.signify.com/en-us/privacy/privacy-notice", legalBasis: "contract", transferMechanism: "EEA" },
    "ArcGIS Online (Esri)": { description: "Mapping and geospatial services for web map tiles", privacyUrl: "https://www.esri.com/en-us/privacy/overview", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Google Static Assets": { description: "Static resources and APIs served from Google infrastructure", privacyUrl: "https://policies.google.com/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    // CDN / infrastructure
    "Google Fonts":       { description: "Web font hosting and delivery service by Google", privacyUrl: "https://policies.google.com/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Google CDN":         { description: "Content delivery network for JavaScript libraries by Google", privacyUrl: "https://policies.google.com/privacy", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "jsDelivr CDN":       { description: "Open-source CDN for npm packages and GitHub releases", privacyUrl: "https://www.jsdelivr.com/privacy-policy", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Cloudflare CDN":     { description: "Content delivery network and DDoS protection by Cloudflare", privacyUrl: "https://www.cloudflare.com/privacypolicy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "AWS CloudFront":     { description: "Content delivery network by Amazon Web Services", privacyUrl: "https://aws.amazon.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    "Fastly CDN":         { description: "Edge cloud platform and content delivery network", privacyUrl: "https://www.fastly.com/privacy/", legalBasis: "legitimate_interest", transferMechanism: "Standard Contractual Clauses" },
    "Akamai CDN":         { description: "Content delivery network and cloud security platform", privacyUrl: "https://www.akamai.com/legal/compliance/privacy-trust-center", legalBasis: "legitimate_interest", transferMechanism: "EU-US Data Privacy Framework" },
    // CMP
    "OneTrust":           { description: "Consent management and privacy compliance platform", privacyUrl: "https://www.onetrust.com/privacy-notice/", legalBasis: "legal_obligation", transferMechanism: "EU-US Data Privacy Framework" },
    "Cookiebot":          { description: "Automated cookie consent management solution", privacyUrl: "https://www.cookiebot.com/en/privacy-policy/", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Usercentrics":       { description: "Consent management platform with TCF support", privacyUrl: "https://usercentrics.com/privacy-policy/", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Cookie Information": { description: "GDPR-compliant cookie consent solution", privacyUrl: "https://cookieinformation.com/privacy-policy/", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "iubenda":            { description: "Privacy policy generator and consent management platform", privacyUrl: "https://www.iubenda.com/privacy-policy/65675", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Axeptio":            { description: "Cookie consent management with conversational UX", privacyUrl: "https://www.axeptio.eu/en/privacy", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "CookieFirst":        { description: "Cookie consent management and compliance platform", privacyUrl: "https://cookiefirst.com/privacy-policy/", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Didomi":             { description: "Consent management and preference platform", privacyUrl: "https://www.didomi.io/privacy-policy", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Termly":             { description: "Privacy policy and cookie consent management platform", privacyUrl: "https://termly.io/our-privacy-policy/", legalBasis: "legal_obligation", transferMechanism: "Standard Contractual Clauses" },
    "Quantcast Choice":   { description: "IAB TCF-certified consent management platform", privacyUrl: "https://www.quantcast.com/privacy/", legalBasis: "legal_obligation", transferMechanism: "EU-US Data Privacy Framework" },
    "CookieHub":          { description: "Cookie consent and compliance management tool", privacyUrl: "https://cookiehub.com/privacy", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Intastellar Analytics": { description: "Privacy-preserving first-party web analytics by Intastellar — event tracking, session analysis, and conversion reporting processed in the EU", privacyUrl: "https://intastellar.eu/legal/privacy", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Intastellar Consents": { description: "Consent management platform by Intastellar Solutions", privacyUrl: "https://intastellar.eu/legal/privacy", legalBasis: "legal_obligation", transferMechanism: "EEA" },
    "Intastellar Shield":   { description: "Spam and bot protection for website forms by Intastellar Solutions — no cookies, no stored messages", privacyUrl: "https://intastellar.eu/legal/privacy", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "Intastellar Accounts": { description: "Sign-in and account services by Intastellar Solutions, International", privacyUrl: "https://intastellar.eu/legal/privacy", legalBasis: "legitimate_interest", transferMechanism: "EEA" },
    "OpenAI":               { description: "AI platform operator; sets a first-party conversion identity cookie and a consent-preference cookie for its advertising pixel integration", privacyUrl: "https://openai.com/policies/privacy-policy", legalBasis: "consent", transferMechanism: "Standard Contractual Clauses" },
};

// Other products or names of a company already in the catalogue share its
// transfer basis, so one company doesn't read as both certified and undocumented.
const SAME_COMPANY = {
    "Google Marketing Platform": "Google Ads",
    "Google Reviews": "Google Ads",
    "Google Inc.": "Google Ads",
    "Google LLC": "Google Ads",
    "HubSpot Cookie Banner": "HubSpot",
    "Twitter / X CDN": "Twitter / X Pixel",
};
for (const [name, company] of Object.entries(SAME_COMPANY)) {
    const { privacyUrl, transferMechanism } = VENDOR_META[company];
    VENDOR_META[name] = { privacyUrl, transferMechanism, ...VENDOR_META[name] };
}

export const CATEGORY_ORDER = { advertising: 0, fingerprinting: 1, analytics: 2, social: 3, functional: 4, security: 5, cdn: 6, "third-party": 7 };

export const BANNER_CATEGORY = {
    advertising:    "marketing",
    fingerprinting: "marketing",
    social:         "marketing",
    analytics:      "analytics",
    functional:     "functional",
    cdn:            "functional",
    cmp:            "necessary",
    // Bot and spam protection (Intastellar Shield): the banner's own
    // "security" group, like Cloudflare's and reCAPTCHA's cookies.
    security:       "security",
    "third-party":  "functional",
};

// ── Cookie name patterns ──────────────────────────────────────────────────────
// Matches well-known first-party cookie names written by third-party scripts,
// so e.g. _ga set on the scanned domain is correctly classified as analytics.
export const COOKIE_NAME_PATTERNS = [
    // Google Analytics (current)
    { prefix: "_gac_",            bannerCategory: "marketing"  },
    { prefix: "_ga",              bannerCategory: "analytics"  }, // _ga, _ga_XXXXX, _gat
    { exact:  "_gid",             bannerCategory: "analytics"  },
    { prefix: "_dc_gtm_",         bannerCategory: "analytics"  }, // Google Tag Manager container
    // Google Analytics (legacy __utm*)
    { exact:  "__utma",           bannerCategory: "analytics"  },
    { exact:  "__utmb",           bannerCategory: "analytics"  },
    { exact:  "__utmc",           bannerCategory: "analytics"  },
    { exact:  "__utmz",           bannerCategory: "analytics"  },
    { exact:  "__utmt",           bannerCategory: "analytics"  },
    { exact:  "__utmv",           bannerCategory: "analytics"  },
    { exact:  "__utmd",           bannerCategory: "analytics"  },
    // Google Ads / Conversion
    { prefix: "_gcl_",            bannerCategory: "marketing"  },
    // Google Advertising / DoubleClick
    { exact:  "NID",              bannerCategory: "marketing"  }, // Google ad profile / personalisation
    { exact:  "IDE",              bannerCategory: "marketing"  }, // DoubleClick ad targeting
    { exact:  "DSID",             bannerCategory: "marketing"  }, // Google ad targeting (signed-in users)
    { exact:  "1P_JAR",           bannerCategory: "marketing"  }, // Google ad targeting / conversion
    { exact:  "__gads",           bannerCategory: "marketing"  }, // Google Ads (publisher-side)
    { exact:  "__gpi",            bannerCategory: "marketing"  }, // Google Publisher Identity
    { exact:  "ANID",             bannerCategory: "marketing"  }, // Google Ads ID (non-EU)
    { exact:  "OTZ",              bannerCategory: "analytics"  }, // Google aggregated analytics
    { exact:  "test_cookie",      bannerCategory: "marketing"  }, // DoubleClick cookie support test
    // Google consent / auth (functional or necessary)
    { exact:  "CONSENT",          bannerCategory: "necessary"  }, // Google consent choice
    { exact:  "SID",              bannerCategory: "functional" }, // Google account session
    { exact:  "HSID",             bannerCategory: "functional" }, // Google account security
    { exact:  "SSID",             bannerCategory: "functional" }, // Google account security
    { exact:  "APISID",           bannerCategory: "functional" }, // Google API auth
    { exact:  "SAPISID",          bannerCategory: "functional" }, // Google secure API auth
    { exact:  "__Secure-ENID",    bannerCategory: "functional" }, // Google account ENID
    // Meta / Facebook
    { exact:  "_fbp",             bannerCategory: "marketing"  },
    { exact:  "_fbc",             bannerCategory: "marketing"  },
    // HubSpot
    { exact:  "__hstc",           bannerCategory: "marketing"  },
    { exact:  "__hssc",           bannerCategory: "marketing"  },
    { exact:  "__hssrc",          bannerCategory: "marketing"  },
    { exact:  "hubspotutk",       bannerCategory: "marketing"  },
    // LinkedIn
    { exact:  "li_sugr",          bannerCategory: "marketing"  },
    { exact:  "UserMatchHistory", bannerCategory: "marketing"  },
    { exact:  "lidc",             bannerCategory: "marketing"  },
    { exact:  "bcookie",          bannerCategory: "marketing"  },
    { exact:  "bscookie",          bannerCategory: "marketing"  },
    { exact:  "ar_debug",          bannerCategory: "marketing"  },
    { exact:  "AnalyticsSyncHistory", bannerCategory: "analytics" },
    { exact:  "li_fat_id_s",          bannerCategory: "marketing"  },
    { exact:  "li_gc",                bannerCategory: "necessary"  },
    // Shopify
    { exact:  "_shopify_s",           bannerCategory: "necessary"  },
    { exact:  "_shopify_y",           bannerCategory: "analytics"  },
    { exact:  "_y",                   bannerCategory: "analytics"  },
    { exact:  "_merchant_marketing",  bannerCategory: "marketing"  },
    { exact:  "_merchant_essential",  bannerCategory: "necessary"  },
    { prefix: "_shopify_essential_",  bannerCategory: "necessary"  },
    // Montonio
    { exact:  "mto_pvs",             bannerCategory: "analytics"  },
    // Barometric cross-device
    { prefix: "barometric",          bannerCategory: "marketing"  },
    // Tapad cross-device
    { prefix: "TapAd_",             bannerCategory: "marketing"  },
    // LiveRamp cross-device
    { exact:  "cg_uuid",            bannerCategory: "marketing"  },
    // Mountain DSP
    { exact:  "guid",               bannerCategory: "marketing"  },
    { exact:  "tt",                 bannerCategory: "marketing"  },
    // HubSpot CRM / experimentation
    { exact:  "brwsr",              bannerCategory: "marketing"  },
    { exact:  "irld",               bannerCategory: "marketing"  },
    { exact:  "laboratory-anonymous-id", bannerCategory: "analytics" },
    { exact:  "_switch_session_id", bannerCategory: "functional" },
    // Google GTM first-party analytics
    { exact:  "FPAU",               bannerCategory: "analytics"  },
    { exact:  "FPID",               bannerCategory: "analytics"  },
    { exact:  "FPLC",               bannerCategory: "analytics"  },
    { exact:  "FPGSID",             bannerCategory: "marketing"  },
    // Twitter/X Pixel
    { exact:  "_twpid",             bannerCategory: "marketing"  },
    // Podscribe podcast attribution
    { prefix: "__pdst",             bannerCategory: "analytics"  },
    // TVSquared cross-media measurement
    { prefix: "_tq_id",             bannerCategory: "analytics"  },
    // Contentsquare session analytics
    { prefix: "_cq_",               bannerCategory: "analytics"  },
    // Impact affiliate tracking
    { prefix: "IR_",                bannerCategory: "marketing"  },
    // Cloudflare user rate limiting
    { exact:  "_cfuvid",            bannerCategory: "security"   },
    // Hotjar
    { prefix: "_hj",              bannerCategory: "analytics"  },
    // Microsoft Clarity
    { exact:  "_clck",            bannerCategory: "analytics"  },
    { exact:  "_clsk",            bannerCategory: "analytics"  },
    { exact:  "CLID",             bannerCategory: "analytics"  },
    // TikTok
    { exact:  "_ttp",             bannerCategory: "marketing"  },
    // Twitter / X
    { exact:  "muc_ads",          bannerCategory: "marketing"  },
    { exact:  "personalization_id", bannerCategory: "marketing" },
    // Amplitude
    { prefix: "amplitude_",       bannerCategory: "analytics"  },
    // Intercom
    { prefix: "intercom-",        bannerCategory: "functional" },
    // Vercel
    { prefix: "_vcrr_",           bannerCategory: "necessary"  },
    // Cloudflare (bot management / security)
    { prefix: "__cf",             bannerCategory: "security"   },
    { exact:  "cf_clearance",     bannerCategory: "security"   },
    // Google reCAPTCHA (bot protection)
    { exact:  "_GRECAPTCHA",      bannerCategory: "security"   },
    // Pinterest
    { prefix: "_pin_",            bannerCategory: "marketing"  },
    { prefix: "_pinterest_",      bannerCategory: "marketing"  },
    // Reddit
    { exact:  "reddaid",          bannerCategory: "marketing"  },
    { exact:  "reddit_session",   bannerCategory: "marketing"  },
    // Klaviyo
    { exact:  "__kla_id",         bannerCategory: "marketing"  },
    // Omnisend
    { exact:  "omnisendSessionID", bannerCategory: "marketing"  },
    // Stripe (payment / functional)
    { prefix: "__stripe_",        bannerCategory: "functional" },
    // Wistia video analytics
    { prefix: "_wijs",            bannerCategory: "analytics"  },
    // Trustpilot
    { prefix: "tp.",              bannerCategory: "marketing"  },
    // Vimeo
    { exact:  "vuid",             bannerCategory: "analytics"  }, // Vimeo user ID for analytics
    { prefix: "v:a:",             bannerCategory: "functional" }, // Vimeo embed session/auth
    // Matomo / Piwik (often self-hosted, appears first-party)
    { prefix: "_pk_id",           bannerCategory: "analytics"  }, // Matomo visitor ID
    { prefix: "_pk_ses",          bannerCategory: "analytics"  }, // Matomo session cookie
    { prefix: "_pk_ref",          bannerCategory: "analytics"  }, // Matomo referrer
    { prefix: "_pk_cvar",         bannerCategory: "analytics"  }, // Matomo custom variables
    // Chat widgets
    { prefix: "crisp-client",     bannerCategory: "functional" }, // Crisp live chat
    { prefix: "drift_",           bannerCategory: "functional" }, // Drift chat
    { prefix: "driftt_",          bannerCategory: "functional" }, // Drift chat (alt prefix)
    { exact:  "__zlcmid",         bannerCategory: "functional" }, // Zendesk/Zopim chat ID
    { prefix: "freshworks",       bannerCategory: "functional" }, // Freshdesk/Freshchat
    // YouTube / Google Video
    { exact:  "PREF",                  bannerCategory: "functional" }, // user preferences (language, playback)
    { exact:  "YSC",                   bannerCategory: "analytics"  }, // session tracking for video views
    { exact:  "VISITOR_INFO1_LIVE",    bannerCategory: "analytics"  }, // bandwidth & feature detection
    { exact:  "VISITOR_PRIVACY_METADATA", bannerCategory: "necessary" }, // stores consent/privacy choice
    { exact:  "GPS",                   bannerCategory: "analytics"  }, // mobile location tracking
    { prefix: "__Secure-YEC",          bannerCategory: "analytics"  },
    { prefix: "__Secure-3PAPISID",     bannerCategory: "marketing"  },
    { prefix: "__Secure-3PSID",        bannerCategory: "marketing"  },
    { prefix: "__Secure-1PAPISID",     bannerCategory: "functional" },
    { prefix: "__Secure-1PSID",        bannerCategory: "functional" },
    // Microsoft Ads / UET
    { exact:  "MUID",             bannerCategory: "marketing"  }, // Microsoft User ID
    { exact:  "MSFPC",            bannerCategory: "marketing"  }, // Microsoft First Party Cookie
    { exact:  "MR",               bannerCategory: "marketing"  }, // Microsoft redirect tracking
    { exact:  "SRM_B",            bannerCategory: "marketing"  }, // Bing remarketing
    { exact:  "ANONCHK",          bannerCategory: "analytics"  }, // Microsoft Clarity anonymous check
    { exact:  "SM",               bannerCategory: "analytics"  }, // Microsoft Clarity session mapping
    { prefix: "_uetsid",          bannerCategory: "marketing"  }, // Microsoft UET session
    { prefix: "_uetvid",          bannerCategory: "marketing"  }, // Microsoft UET visitor
    // Adobe Analytics
    { exact:  "mk_epub",          bannerCategory: "marketing"  }, // Apple marketing attribution
    { exact:  "s_vi",             bannerCategory: "analytics"  }, // Adobe Analytics visitor ID
    { exact:  "s_fid",            bannerCategory: "analytics"  }, // Adobe Analytics fallback visitor ID
    { exact:  "s_cc",             bannerCategory: "analytics"  }, // Adobe Analytics cookie check
    { exact:  "s_sq",             bannerCategory: "analytics"  }, // Adobe Analytics click map
    { exact:  "s_nr",             bannerCategory: "analytics"  }, // Adobe Analytics return visit
    { prefix: "AMCV_",            bannerCategory: "analytics"  }, // Adobe Marketing Cloud visitor
    { prefix: "AMCVS_",           bannerCategory: "analytics"  }, // Adobe Marketing Cloud session
    // Adobe Target / Audience Manager
    { exact:  "mbox",             bannerCategory: "marketing"  }, // Adobe Target
    { prefix: "mboxSession",      bannerCategory: "marketing"  }, // Adobe Target session
    { exact:  "at_check",         bannerCategory: "marketing"  }, // Adobe Target cookie check
    { exact:  "demdex",           bannerCategory: "marketing"  }, // Adobe Audience Manager user ID
    { exact:  "dpm",              bannerCategory: "marketing"  }, // Adobe Audience Manager DPM
    // Segment
    { prefix: "ajs_",             bannerCategory: "analytics"  }, // ajs_anonymous_id, ajs_user_id
    // Mixpanel
    { prefix: "mp_",              bannerCategory: "analytics"  }, // Mixpanel distinct ID / properties
    // FullStory
    { exact:  "fs_uid",           bannerCategory: "analytics"  }, // FullStory user ID
    { prefix: "fs_",              bannerCategory: "analytics"  }, // FullStory session cookies
    // Heap
    { prefix: "_hp2_",            bannerCategory: "analytics"  }, // Heap analytics
    { prefix: "_hp2id",           bannerCategory: "analytics"  }, // Heap visitor ID
    // Yandex Metrica
    { prefix: "_ym_",             bannerCategory: "analytics"  }, // _ym_uid, _ym_d, _ym_isad, etc.
    { exact:  "yabs-sid",         bannerCategory: "marketing"  }, // Yandex advertising session
    // Snapchat Pixel
    { exact:  "_scid",            bannerCategory: "marketing"  }, // Snapchat click ID
    { exact:  "_sctr",            bannerCategory: "marketing"  }, // Snapchat tracking
    // Twitter / X (extended)
    { exact:  "ct0",              bannerCategory: "marketing"  }, // Twitter CSRF / tracking token
    { exact:  "twid",             bannerCategory: "marketing"  }, // Twitter user ID
    { prefix: "guest_id",         bannerCategory: "marketing"  }, // guest_id, guest_id_marketing, guest_id_ads
    // Criteo
    { exact:  "cto_bundle",       bannerCategory: "marketing"  }, // Criteo ad bundle
    { exact:  "cto_tld_test",     bannerCategory: "marketing"  }, // Criteo TLD test
    // Taboola
    { exact:  "t_gid",            bannerCategory: "marketing"  }, // Taboola global ID
    { prefix: "taboola_",         bannerCategory: "marketing"  }, // Taboola session/user
    // Outbrain
    { exact:  "obuid",            bannerCategory: "marketing"  }, // Outbrain user ID
    // Quora Pixel
    { exact:  "_qca",             bannerCategory: "marketing"  }, // Quora conversion / audience
    // Pardot / Salesforce Marketing Cloud
    { prefix: "visitor_id",       bannerCategory: "marketing"  }, // Pardot visitor tracking
    { prefix: "lpv",              bannerCategory: "marketing"  }, // Pardot page view tracking
    { exact:  "pardot",           bannerCategory: "marketing"  }, // Pardot session
    // Braze
    { prefix: "__braze_",         bannerCategory: "marketing"  }, // Braze engagement/targeting
    // OpenAI
    { exact:  "__oaiq_consent",   bannerCategory: "necessary"  }, // OpenAI tracking consent preference
    { exact:  "__obref",          bannerCategory: "marketing"  }, // OpenAI hybrid Pixel/CAPI first-party identity for conversion attribution
    // Session recording & heatmaps
    { prefix: "mf_",              bannerCategory: "analytics"  }, // Mouseflow
    { prefix: "SL_",              bannerCategory: "analytics"  }, // Smartlook
    { exact:  "_lo_uid",          bannerCategory: "analytics"  }, // Lucky Orange user ID
    { exact:  "_lo_v",            bannerCategory: "analytics"  }, // Lucky Orange visit count
    { prefix: "__chartbeat",      bannerCategory: "analytics"  }, // Chartbeat
    // Woopra
    { exact:  "wooTracker",       bannerCategory: "analytics"  }, // Woopra visitor tracker
    // GitHub
    { exact:  "_octo",                bannerCategory: "analytics"  }, // GitHub session analytics
    { exact:  "preferred_color_mode", bannerCategory: "functional" }, // UI colour preference
    { exact:  "tz",                   bannerCategory: "functional" }, // timezone preference
    { exact:  "cpu_bucket",           bannerCategory: "analytics"  }, // performance A/B bucketing
    { exact:  "color_mode",           bannerCategory: "functional" }, // extended colour mode settings
    { exact:  "dotcom_user",          bannerCategory: "functional" }, // remembers last signed-in username
    // Generic preference cookies (appear first-party on many platforms)
    { exact:  "timezone",             bannerCategory: "functional" },
    { exact:  "language",             bannerCategory: "functional" },
    { exact:  "lang",                 bannerCategory: "functional" },
    { exact:  "locale",               bannerCategory: "functional" },
    { exact:  "region",               bannerCategory: "functional" },
    { exact:  "country",              bannerCategory: "functional" },
    { exact:  "country_code",         bannerCategory: "functional" },
    { exact:  "currency",             bannerCategory: "functional" },
    { exact:  "market",               bannerCategory: "functional" },
    { exact:  "geo",                  bannerCategory: "functional" },
    { exact:  "geo_country",          bannerCategory: "functional" },
    { exact:  "user_lang",            bannerCategory: "functional" },
    { exact:  "user_locale",          bannerCategory: "functional" },
    { exact:  "user_region",          bannerCategory: "functional" },
    { exact:  "user_country",         bannerCategory: "functional" },
    { exact:  "preferred_language",   bannerCategory: "functional" },
    { exact:  "site_language",        bannerCategory: "functional" },
    { exact:  "selected_language",    bannerCategory: "functional" },
    { exact:  "display_currency",     bannerCategory: "functional" },
    { exact:  "price_currency",       bannerCategory: "functional" },
    { exact:  "dark_mode",            bannerCategory: "functional" },
    { exact:  "color_scheme",         bannerCategory: "functional" },
    { exact:  "theme",                bannerCategory: "functional" },
    { exact:  "font_size",            bannerCategory: "functional" },
    { exact:  "sidebar",              bannerCategory: "functional" },
    // VWO (Visual Website Optimizer) A/B testing & experimentation
    { exact:  "_vwo_consent",         bannerCategory: "necessary"  }, // consent record
    { exact:  "_vis_opt_test_cookie", bannerCategory: "necessary"  }, // browser cookie-support test
    { exact:  "_vis_opt_out",         bannerCategory: "necessary"  }, // visitor opt-out flag
    { exact:  "_vis_opt",             bannerCategory: "analytics"  }, // VWO initialisation cookie
    { exact:  "_vwo_uuid",            bannerCategory: "analytics"  }, // persistent visitor ID
    { exact:  "_vwo_uuid_v2",         bannerCategory: "analytics"  }, // visitor ID v2
    { exact:  "_vwo_ds",              bannerCategory: "analytics"  }, // visitor segment data
    { exact:  "_vwo_sn",              bannerCategory: "analytics"  }, // session number
    { prefix: "_vis_opt_exp_",        bannerCategory: "analytics"  }, // per-experiment assignment/goal
    { prefix: "_vwo_",                bannerCategory: "analytics"  }, // all other VWO cookies
    { prefix: "_vis_opt_",            bannerCategory: "analytics"  }, // all other _vis_opt_ cookies
    // ASP.NET Core framework cookies (more-specific prefixes first)
    { prefix: ".AspNetCore.Antiforgery.",          bannerCategory: "necessary"  },
    { prefix: ".AspNetCore.Correlation.",          bannerCategory: "necessary"  },
    { prefix: ".AspNetCore.OpenIdConnect.Nonce.",  bannerCategory: "necessary"  },
    { exact:  ".AspNetCore.Session",               bannerCategory: "necessary"  },
    { prefix: ".AspNetCore.Identity.",             bannerCategory: "functional" },
    { prefix: ".AspNetCore.",                      bannerCategory: "necessary"  },
    // Auth0 identity platform
    { exact:  "auth0",                             bannerCategory: "functional" },
    { exact:  "auth0_compat",                      bannerCategory: "functional" },
    { exact:  "_legacy_auth0",                     bannerCategory: "functional" },
    { exact:  "_legacy_auth0_compat",              bannerCategory: "functional" },
    { exact:  "did",                               bannerCategory: "functional" },
    { exact:  "did_compat",                        bannerCategory: "functional" },
    { exact:  "auth0_user_lang",                   bannerCategory: "functional" },
    { prefix: "_a0_nonce_",                        bannerCategory: "necessary"  },
    { prefix: "com.auth0.auth.",                   bannerCategory: "necessary"  },
    // Microsoft Azure load balancing
    { exact:  "ARRAffinity",                       bannerCategory: "necessary"  },
    { exact:  "ARRAffinitySameSite",               bannerCategory: "necessary"  },
    // Server-side session cookies
    { exact:  "PHPSESSID",            bannerCategory: "necessary"  },
    { exact:  "JSESSIONID",           bannerCategory: "necessary"  },
    { exact:  "ASP.NET_SessionId",    bannerCategory: "necessary"  },
    // CSRF protection
    { exact:  "XSRF-TOKEN",           bannerCategory: "necessary"  },
    { exact:  "csrf_token",           bannerCategory: "necessary"  },
    // WordPress
    { prefix: "wordpress_",           bannerCategory: "functional" },
    { prefix: "wp-settings-",         bannerCategory: "functional" },
    { exact:  "wordpress_test_cookie", bannerCategory: "necessary" },
    { exact:  "comment_author",       bannerCategory: "functional" },
    // Consent management platforms (necessary)
    { prefix: "OptanonConsent",   bannerCategory: "necessary"  },
    { exact:  "OptanonAlertBoxClosed", bannerCategory: "necessary" },
    { prefix: "CookieConsent",    bannerCategory: "necessary"  },
    { prefix: "cookieyes",        bannerCategory: "necessary"  },
    { prefix: "cc_cookie",        bannerCategory: "necessary"  },
    { prefix: "cmplz_",           bannerCategory: "necessary"  },
    { prefix: "euconsent",        bannerCategory: "necessary"  },
    { prefix: "GDPR",             bannerCategory: "necessary"  },
    { prefix: "uc_",              bannerCategory: "necessary"  }, // Usercentrics
    { exact:  "CookieInformationConsent", bannerCategory: "necessary"  }, // Cookie Information
    { prefix: "_iub_cs-",         bannerCategory: "necessary"  }, // iubenda consent
    { exact:  "didomi_token",     bannerCategory: "necessary"  }, // Didomi consent
    { prefix: "didomi_",          bannerCategory: "necessary"  }, // Didomi (other)
    { exact:  "IntastellarConsentSolution", bannerCategory: "necessary" }, // Intastellar Consents record
    { exact:  "_ia_v",            bannerCategory: "analytics"  }, // Intastellar Analytics visitor ID
    { exact:  "_ia_s",            bannerCategory: "analytics"  }, // Intastellar Analytics session ID
    { exact:  "_ia_cid",          bannerCategory: "analytics"  }, // Intastellar Analytics click-ID/UTM attribution
    { prefix: "_ia_abv_",         bannerCategory: "analytics"  }, // Intastellar Analytics A/B test variant decision
    // ASP.NET Core framework cookies
    { prefix: ".AspNetCore.",              bannerCategory: "necessary"  },
];

// Cookies whose purpose differs from their vendor's main category. Each one
// is a deliberate exception, so keep the reason next to it.
const COOKIE_CATEGORY_OVERRIDES = {
    _vwo_consent: "necessary", // VWO's record of the visitor's consent choice
};

const vendorCategory = (service) => {
    const entry = service && TRACKERS.find((t) => t.service === service);
    return entry ? BANNER_CATEGORY[entry.category] || null : null;
};

/**
 * One rule for every cookie category: a documented override, then a tracking
 * vendor that owns the cookie, then the name table (which also knows when a
 * CDN's or CMP's cookie is strictly necessary). The caller decides the
 * fallback for a cookie none of those can place.
 */
export function cookieCategory(name, matchedVendorService = null) {
    if (Object.hasOwn(COOKIE_CATEGORY_OVERRIDES, name)) return COOKIE_CATEGORY_OVERRIDES[name];
    const owner = vendorCategory(vendorFromCookieName(name));
    if (owner === "marketing" || owner === "analytics") return owner;
    return categoryFromCookieName(name)
        ?? vendorCategory(matchedVendorService);
}

export function categoryFromCookieName(name) {
    for (const p of COOKIE_NAME_PATTERNS) {
        if (p.exact  && name === p.exact)           return p.bannerCategory;
        if (p.prefix && name.startsWith(p.prefix))  return p.bannerCategory;
    }
    return null;
}

// ── First-party cookie → vendor attribution ───────────────────────────────────
// Used when a cookie is set on the first-party domain (so domain-matching can't
// identify the vendor) but the name is well-known enough to attribute it.
export const COOKIE_VENDOR_HINTS = [
    { prefix: "_gac_",                  service: "Google Ads"              },
    { prefix: "_ga",                    service: "Google Analytics"        },
    { exact:  "_gid",                   service: "Google Analytics"        },
    { exact:  "_gcl_au",                service: "Google Tag Manager"      },
    { prefix: "_gcl_",                  service: "Google Ads"              },
    { prefix: "_hj",                    service: "Hotjar"                  },
    { exact:  "_fbp",                   service: "Facebook / Meta Pixel"   },
    { exact:  "_fbc",                   service: "Facebook / Meta Pixel"   },
    { exact:  "hubspotutk",             service: "HubSpot"                 },
    { exact:  "__hstc",                 service: "HubSpot"                 },
    { exact:  "__hssc",                 service: "HubSpot"                 },
    { exact:  "__hssrc",                service: "HubSpot"                 },
    { exact:  "li_sugr",                service: "LinkedIn Insight Tag"    },
    { exact:  "UserMatchHistory",       service: "LinkedIn Insight Tag"    },
    { exact:  "lidc",                   service: "LinkedIn Insight Tag"    },
    { exact:  "bcookie",                service: "LinkedIn Insight Tag"    },
    { exact:  "bscookie",               service: "LinkedIn Insight Tag"    },
    { exact:  "li_gc",                  service: "LinkedIn Insight Tag"    },
    { exact:  "ar_debug",               service: "LinkedIn Insight Tag"    },
    { exact:  "AnalyticsSyncHistory",   service: "LinkedIn Insight Tag"    },
    { exact:  "li_fat_id_s",            service: "LinkedIn Insight Tag"    },
    { exact:  "_clck",                  service: "Microsoft Clarity"       },
    { exact:  "_clsk",                  service: "Microsoft Clarity"       },
    { exact:  "CLID",                   service: "Microsoft Clarity"       },
    { exact:  "ANONCHK",               service: "Microsoft Clarity"       },
    { exact:  "SM",                     service: "Microsoft Clarity"       },
    { prefix: "_uetsid",               service: "Microsoft Advertising"   },
    { prefix: "_uetvid",               service: "Microsoft Advertising"   },
    { exact:  "MUID",                   service: "Microsoft Advertising"   },
    { exact:  "MSFPC",                  service: "Microsoft Advertising"   },
    { exact:  "MR",                     service: "Microsoft Advertising"   },
    { exact:  "SRM_B",                  service: "Microsoft Advertising"   },
    { exact:  "_ttp",                   service: "TikTok Pixel"            },
    { exact:  "muc_ads",               service: "Twitter / X Pixel"       },
    { exact:  "personalization_id",    service: "Twitter / X Pixel"       },
    { prefix: "_pin_",                  service: "Pinterest"               },
    { prefix: "_pinterest_",            service: "Pinterest"               },
    { exact:  "_vwo_consent",           service: "VWO"                     },
    { prefix: "_vwo_",                  service: "VWO"                     },
    { exact:  "_vis_opt",               service: "VWO"                     },
    { prefix: "_vis_opt_",              service: "VWO"                     },
    { exact:  "__kla_id",              service: "Klaviyo"                 },
    { exact:  "omnisendSessionID",      service: "Omnisend"                },
    { prefix: "amplitude_",            service: "Amplitude"               },
    { prefix: "__stripe_",             service: "Stripe"                  },
    { prefix: "_wijs",                  service: "Wistia"                  },
    { prefix: "tp.",                    service: "Trustpilot"              },
    { exact:  "reddaid",               service: "Reddit Pixel"            },
    { exact:  "__cf_bm",               service: "Cloudflare"              },
    { exact:  "cf_clearance",          service: "Cloudflare"              },
    { prefix: "__cf",                   service: "Cloudflare"              },
    { exact:  "_GRECAPTCHA",           service: "Google reCAPTCHA"        },
    { prefix: "_vcrr_",                service: "Vercel"                  },
    { prefix: "barometric",        service: "Barometric"          },
    { prefix: "TapAd_",            service: "Tapad"               },
    { exact:  "cg_uuid",           service: "LiveRamp"            },
    { exact:  "brwsr",             service: "HubSpot"             },
    { exact:  "irld",              service: "HubSpot"             },
    { exact:  "laboratory-anonymous-id", service: "HubSpot"      },
    { exact:  "_switch_session_id",service: "HubSpot"             },
    { exact:  "FPAU",              service: "Google Analytics"    },
    { exact:  "FPGSID",           service: "Google Ads"          },
    { exact:  "_twpid",            service: "Twitter / X Pixel"   },
    { prefix: "__pdst",            service: "Podscribe"           },
    { prefix: "_tq_id",            service: "TVSquared"           },
    { prefix: "_cq_",              service: "Contentsquare"       },
    { prefix: "IR_",               service: "Impact"              },
    { exact:  "_cfuvid",           service: "Cloudflare"          },
    { exact:  "PREF",              service: "YouTube"             },
    { exact:  "YSC",               service: "YouTube"             },
    { exact:  "VISITOR_INFO1_LIVE", service: "YouTube"            },
    { exact:  "VISITOR_PRIVACY_METADATA", service: "YouTube"      },
    { exact:  "GPS",               service: "YouTube"             },
    { prefix: "__Secure-YEC",      service: "YouTube"             },
    { exact:  "s_vi",              service: "Adobe Analytics"     },
    { exact:  "s_fid",             service: "Adobe Analytics"     },
    { exact:  "s_cc",              service: "Adobe Analytics"     },
    { exact:  "s_sq",              service: "Adobe Analytics"     },
    { exact:  "s_nr",              service: "Adobe Analytics"     },
    { exact:  "geo",               service: "Apple"               },
    { exact:  "mk_epub",           service: "Apple"               },
    { prefix: "__Secure-3PAPISID", service: "Google"              },
    { prefix: "__Secure-3PSID",    service: "Google"              },
    { prefix: "__Secure-1PAPISID", service: "Google"              },
    { prefix: "__Secure-1PSID",    service: "Google"              },
    { prefix: "_dc_gtm_",          service: "Google Tag Manager"  },
    { exact:  "FPID",              service: "Google Tag Manager"  },
    { exact:  "FPLC",              service: "Google Tag Manager"  },
    { exact:  "_shopify_s",        service: "Shopify"             },
    { exact:  "_shopify_y",        service: "Shopify"             },
    { exact:  "_y",                service: "Shopify"             },
    { exact:  "_merchant_marketing", service: "Shopify"           },
    { exact:  "_merchant_essential", service: "Shopify"           },
    { prefix: "_shopify_essential_", service: "Shopify"           },
    { exact:  "mto_pvs",           service: "Montonio"            },
    { exact:  "__utma",            service: "Google Analytics"    },
    { exact:  "__utmb",            service: "Google Analytics"    },
    { exact:  "__utmc",            service: "Google Analytics"    },
    { exact:  "__utmt",            service: "Google Analytics"    },
    { exact:  "__utmv",            service: "Google Analytics"    },
    { exact:  "__utmd",            service: "Google Analytics"    },
    { exact:  "guid",              service: "Mountain"            },
    { exact:  "tt",                service: "Mountain"            },
    { exact:  "OTZ",              service: "Google Analytics"    },
    { exact:  "vuid",              service: "Vimeo"               },
    { prefix: "v:a:",             service: "Vimeo"               },
    { prefix: "_pk_id",            service: "Matomo"              },
    { prefix: "_pk_ses",           service: "Matomo"              },
    { prefix: "_pk_ref",           service: "Matomo"              },
    { prefix: "_pk_cvar",          service: "Matomo"              },
    { prefix: "AMCV_",             service: "Adobe Analytics"     },
    { prefix: "AMCVS_",            service: "Adobe Analytics"     },
    { prefix: "ajs_",              service: "Segment"             },
    { prefix: "mp_",               service: "Mixpanel"            },
    { exact:  "fs_uid",            service: "FullStory"           },
    { prefix: "fs_",               service: "FullStory"           },
    { prefix: "_hp2_",             service: "Heap"                },
    { prefix: "_hp2id",            service: "Heap"                },
    { prefix: "_ym_",              service: "Yandex Metrica"      },
    { prefix: "mf_",               service: "Mouseflow"           },
    { prefix: "SL_",               service: "Smartlook"           },
    { exact:  "_lo_uid",           service: "Lucky Orange"        },
    { exact:  "_lo_v",             service: "Lucky Orange"        },
    { prefix: "__chartbeat",       service: "Chartbeat"           },
    { exact:  "cpu_bucket",        service: "Chartbeat"           },
    { exact:  "wooTracker",        service: "Woopra"              },
    { exact:  "_octo",             service: "GitHub"              },
    { exact:  "IntastellarConsentSolution", service: "Intastellar Consents" },
    // Google Ads / DoubleClick / account
    { exact:  "NID",                  service: "Google"                 },
    { exact:  "DSID",                 service: "Google"                 },
    { exact:  "1P_JAR",               service: "Google"                 },
    { exact:  "__gads",               service: "Google"                 },
    { exact:  "__gpi",                service: "Google"                 },
    { exact:  "ANID",                 service: "Google"                 },
    { exact:  "test_cookie",          service: "Google"                 },
    { exact:  "CONSENT",              service: "Google"                 },
    { exact:  "SID",                  service: "Google"                 },
    { exact:  "HSID",                 service: "Google"                 },
    { exact:  "SSID",                 service: "Google"                 },
    { exact:  "APISID",               service: "Google"                 },
    { exact:  "SAPISID",              service: "Google"                 },
    { exact:  "__Secure-ENID",        service: "Google"                 },
    // Reddit
    { exact:  "reddit_session",       service: "Reddit"                 },
    // Chat widgets
    { prefix: "crisp-client",         service: "Crisp"                  },
    { prefix: "drift_",               service: "Drift"                  },
    { prefix: "driftt_",              service: "Drift"                  },
    { exact:  "__zlcmid",             service: "Zendesk"                },
    { prefix: "freshworks",           service: "Freshworks"             },
    // Adobe Target / Audience Manager
    { exact:  "mbox",                 service: "Adobe Target"           },
    { prefix: "mboxSession",          service: "Adobe Target"           },
    { exact:  "at_check",             service: "Adobe Target"           },
    { exact:  "demdex",               service: "Adobe Audience Manager" },
    { exact:  "dpm",                  service: "Adobe Audience Manager" },
    // Yandex
    { exact:  "yabs-sid",             service: "Yandex Metrica"         },
    // Snapchat
    { exact:  "_scid",                service: "Snapchat Pixel"         },
    { exact:  "_sctr",                service: "Snapchat Pixel"         },
    // Twitter / X (extended)
    { exact:  "ct0",                  service: "Twitter / X"            },
    { exact:  "twid",                 service: "Twitter / X"            },
    { prefix: "guest_id",             service: "Twitter / X"            },
    // Criteo
    { exact:  "cto_bundle",           service: "Criteo"                 },
    { exact:  "cto_tld_test",         service: "Criteo"                 },
    // Taboola
    { exact:  "t_gid",                service: "Taboola"                },
    { prefix: "taboola_",             service: "Taboola"                },
    // Outbrain
    { exact:  "obuid",                service: "Outbrain"               },
    // Quora
    { exact:  "_qca",                 service: "Quora Pixel"            },
    // Pardot / Salesforce Marketing Cloud
    { prefix: "visitor_id",           service: "Pardot"                 },
    { prefix: "lpv",                  service: "Pardot"                 },
    { exact:  "pardot",               service: "Pardot"                 },
    // Braze
    { prefix: "__braze_",             service: "Braze"                  },
    // GitHub preference cookies
    { exact:  "preferred_color_mode", service: "GitHub"                 },
    { exact:  "tz",                   service: "GitHub"                 },
    { exact:  "color_mode",           service: "GitHub"                 },
    { exact:  "dotcom_user",          service: "GitHub"                 },
    // ASP.NET Core
    { prefix: ".AspNetCore.",         service: "ASP.NET Core"           },
    // Auth0
    { exact:  "auth0",               service: "Auth0"                  },
    { exact:  "auth0_compat",        service: "Auth0"                  },
    { exact:  "_legacy_auth0",       service: "Auth0"                  },
    { exact:  "_legacy_auth0_compat", service: "Auth0"                 },
    { exact:  "did",                 service: "Auth0"                  },
    { exact:  "did_compat",          service: "Auth0"                  },
    { exact:  "auth0_user_lang",     service: "Auth0"                  },
    { prefix: "_a0_nonce_",          service: "Auth0"                  },
    { prefix: "com.auth0.auth.",     service: "Auth0"                  },
    // Microsoft Azure
    { exact:  "ARRAffinity",         service: "Microsoft Azure"        },
    { exact:  "ARRAffinitySameSite", service: "Microsoft Azure"        },
    // WordPress
    { prefix: "wordpress_",          service: "WordPress"              },
    { prefix: "wp-settings-",        service: "WordPress"              },
    { exact:  "wordpress_test_cookie", service: "WordPress"            },
    { exact:  "comment_author",      service: "WordPress"              },
    // Consent management platforms
    { prefix: "OptanonConsent",      service: "OneTrust"               },
    { exact:  "OptanonAlertBoxClosed", service: "OneTrust"             },
    { prefix: "CookieConsent",       service: "Cookiebot"              },
    { prefix: "cookieyes",           service: "CookieYes"              },
    { prefix: "cc_cookie",           service: "Cookie Consent"         },
    { prefix: "cmplz_",             service: "Complianz"              },
    { prefix: "euconsent",           service: "IAB TCF"                },
    { prefix: "uc_",                service: "Usercentrics"           },
    { exact:  "CookieInformationConsent", service: "Cookie Information" },
    { prefix: "_iub_cs-",           service: "iubenda"                },
    { exact:  "didomi_token",        service: "Didomi"                 },
    { prefix: "didomi_",            service: "Didomi"                 },
    // OpenAI
    { exact:  "__oaiq_consent",     service: "OpenAI"                 },
    { exact:  "__obref",            service: "OpenAI"                 },
    // Intastellar Analytics
    { exact:  "_ia_v",              service: "Intastellar Analytics"  },
    { exact:  "_ia_s",              service: "Intastellar Analytics"  },
    { exact:  "_ia_cid",            service: "Intastellar Analytics"  },
    { prefix: "_ia_abv_",           service: "Intastellar Analytics"  },
];

export function vendorFromCookieName(name) {
    for (const p of COOKIE_VENDOR_HINTS) {
        if (p.exact  && name === p.exact)          return p.service;
        if (p.prefix && name.startsWith(p.prefix)) return p.service;
    }
    return null;
}

// ── Cookie descriptions ───────────────────────────────────────────────────────
export const COOKIE_META = [
    // YouTube
    { exact:  "PREF",                     description: "YouTube preference cookie — stores user settings such as language, playback speed, and volume." },
    { exact:  "YSC",                      description: "YouTube session cookie — tracks video views and interactions during a browser session." },
    { exact:  "VISITOR_INFO1_LIVE",       description: "YouTube bandwidth detection cookie — estimates connection speed to optimise video quality." },
    { exact:  "VISITOR_PRIVACY_METADATA", description: "YouTube privacy metadata cookie — stores the user's privacy and consent choices for YouTube." },
    { exact:  "GPS",                      description: "YouTube GPS cookie — registers a unique ID on mobile devices to enable location-based advertising." },
    { prefix: "__Secure-YEC",             description: "YouTube encrypted session cookie — maintains session state for signed-in users." },
    { prefix: "__Secure-3PAPISID",        description: "Google cross-site API session cookie — identifies signed-in Google users on third-party websites to enable personalised advertising and Google service integration." },
    { prefix: "__Secure-3PSID",           description: "Google cross-site session cookie — identifies signed-in Google users on third-party websites for ad personalisation and cross-site tracking. Blocked by Safari ITP and Firefox ETP." },
    { prefix: "__Secure-1PAPISID",        description: "Google first-party API session cookie — authenticates API requests for signed-in users." },
    { prefix: "__Secure-1PSID",           description: "Google first-party session ID — maintains session state for signed-in Google users." },
    // Google Analytics
    { exact:  "_ga",                    description: "Google Analytics client ID — identifies a unique visitor across sessions. Expires after 2 years." },
    { exact:  "_gid",                   description: "Google Analytics session cookie — distinguishes users within a 24-hour session." },
    { prefix: "_ga_",                   description: "Google Analytics 4 property cookie — stores session state for a specific GA4 measurement ID." },
    { prefix: "_gat",                   description: "Google Analytics throttle cookie — limits the request rate to Google Analytics. Expires after 1 minute." },
    { prefix: "_gac_",                  description: "Google Ads campaign cookie — stores campaign click information for conversion attribution." },
    { exact:  "_gcl_au",               description: "Google Conversion Linker cookie — set by Google Tag Manager to link ad clicks to conversions." },
    { prefix: "_gcl_aw",               description: "Google Ads click ID — stores the Google Click Identifier (GCLID) for conversion tracking." },
    { prefix: "_gcl_dc",               description: "Google DoubleClick click ID — stores the DCLID for display ad conversion tracking." },
    { prefix: "_gcl_",                 description: "Google conversion linker cookie — associates ad clicks with on-site actions for attribution." },
    { prefix: "_dc_gtm_",              description: "Google Tag Manager container throttle cookie — limits the firing rate of a specific GTM container tag. Expires after 1 minute." },
    // Old Google Analytics (ga.js / urchin)
    { exact:  "__utma",                 description: "Google Analytics legacy cookie — tracks unique visitors and session count. Expires after 2 years." },
    { exact:  "__utmb",                 description: "Google Analytics legacy session cookie — tracks session start time. Expires after 30 minutes." },
    { exact:  "__utmc",                 description: "Google Analytics legacy session end cookie — used to determine whether to start a new session." },
    { exact:  "__utmz",                 description: "Google Analytics legacy referral cookie — stores traffic source and campaign data. Expires after 6 months." },
    { exact:  "__utmt",                 description: "Google Analytics legacy throttle cookie — limits the request rate to Google Analytics. Expires after 10 minutes." },
    { exact:  "__utmv",                 description: "Google Analytics legacy custom variable cookie — stores visitor-level custom segmentation data. Expires after 2 years." },
    { exact:  "__utmd",                 description: "Google Analytics legacy domain cookie — stores domain information used for cross-domain tracking configuration." },
    { exact:  "OTZ",                    description: "Google personalisation cookie — used for aggregated analysis of website visits to Google services. Expires after 1 month." },
    // Hotjar
    { exact:  "_hjid",                  description: "Hotjar user ID cookie — assigns a unique ID to a visitor to track across sessions. Expires after 1 year." },
    { prefix: "_hjSession_",            description: "Hotjar current session data — stores session attributes including whether the user is in a recording sample." },
    { prefix: "_hjSessionUser_",        description: "Hotjar session user cookie — stores the Hotjar user ID and session start time. Expires after 1 year." },
    { exact:  "_hjAbsoluteSessionInProgress", description: "Hotjar session flag — detects the first pageview of a session. Expires after 30 minutes." },
    { exact:  "_hjFirstSeen",           description: "Hotjar first visit marker — identifies whether this is a visitor's first session. Session cookie." },
    { prefix: "_hjIncludedIn",          description: "Hotjar sampling flag — determines whether this visitor is included in a data sample. Session cookie." },
    { prefix: "_hj",                    description: "Hotjar tracking cookie — used for session recording, heatmaps and visitor behaviour analysis." },
    // Facebook / Meta
    { exact:  "_fbp",                   description: "Facebook Pixel browser ID — identifies browsers for ad delivery and conversion measurement. Expires after 3 months." },
    { exact:  "_fbc",                   description: "Facebook click ID — stores the fbclid URL parameter from a Facebook ad click. Expires after 3 months." },
    // Barometric
    { exact:  "barometric[cuid]",      description: "Barometric cross-device ID — stores a unique identifier for cross-device ad targeting and programmatic advertising attribution." },
    { prefix: "barometric",            description: "Barometric advertising cookie — stores a unique identifier for cross-device ad targeting and programmatic advertising attribution via Barometric's platform." },
    // Tapad
    { exact:  "TapAd_TS",              description: "Tapad sync timestamp — records when Tapad's cross-device identity graph was last synchronised for this browser." },
    { exact:  "TapAd_DID",             description: "Tapad device ID — stores a unique device identifier for cross-device ad targeting and frequency capping across Tapad's network." },
    { exact:  "TapAd_3WAY_SYNCS",      description: "Tapad sync counter — tracks the number of three-way cookie sync operations performed for cross-device identity resolution." },
    { prefix: "TapAd_",                description: "Tapad cross-device cookie — stores a unique device identifier for Tapad's cross-device identity graph, used for ad targeting and frequency capping across connected devices." },
    // LiveRamp
    { exact:  "cg_uuid",               description: "Cross-device advertising UUID — stores a unique identifier used for cross-site audience targeting and ad personalisation." },
    // HubSpot
    { exact:  "brwsr",                 description: "HubSpot browser ID — identifies the visitor's browser for marketing analytics and retargeting on HubSpot-owned domains." },
    { exact:  "irld",                  description: "HubSpot redirect ID — records inbound link clicks and campaign attribution on HubSpot landing pages." },
    { exact:  "laboratory-anonymous-id", description: "HubSpot experiment ID — assigns an anonymous identifier for HubSpot's internal A/B testing and feature experimentation platform." },
    { exact:  "_switch_session_id",    description: "HubSpot portal switch session — tracks the active session when switching between HubSpot portals. Expires after 6 months." },
    // Google GTM first-party
    { exact:  "FPAU",                  description: "Google first-party analytics URL — set by Google Tag Manager's first-party mode to collect analytics without third-party cookies." },
    { exact:  "FPGSID",               description: "Google first-party session ID for advertising — set by Google Ads to identify and correlate browsing sessions across Google's advertising infrastructure for conversion measurement. Expires at end of session." },
    { exact:  "FPID",                  description: "Google first-party ID — set by Google Tag Manager's server-side tagging container to identify visitors without relying on third-party cookies. Expires after 2 years." },
    { exact:  "FPLC",                  description: "Google first-party landing cookie — short-lived companion to FPID that carries the first-party click ID for the current browsing session. Session cookie." },
    // Twitter / X
    { exact:  "_twpid",                description: "Twitter/X pixel ID — identifies the visitor for Twitter/X advertising attribution and retargeting. Expires after 2 years." },
    // Podscribe
    { prefix: "__pdst",                description: "Podscribe attribution cookie — tracks user activity for podcast advertising attribution and cross-channel reach measurement." },
    // TVSquared
    { prefix: "_tq_id",                description: "TVSquared pixel ID — stores a viewer identifier for cross-media TV and streaming advertising measurement." },
    // Contentsquare
    { exact:  "_cq_duid",              description: "Contentsquare device ID — stores a unique device identifier for session recording and user journey analysis." },
    { exact:  "_cq_suid",              description: "Contentsquare session user ID — assigns a unique ID to each visitor session for heatmap and session replay analysis." },
    { exact:  "_cq_session",           description: "Contentsquare session cookie — tracks the current visitor session for digital experience analytics. Expires after 30 minutes." },
    { exact:  "_cq_s",                 description: "Contentsquare segment cookie — stores visitor segment data for digital experience analytics and personalisation." },
    { prefix: "_cq_",                  description: "Contentsquare analytics cookie — used for digital experience analytics, session recording and user journey analysis." },
    // Impact affiliate
    { exact:  "IR_PI",                 description: "Impact page impression cookie — tracks page views for Impact's affiliate and partnership attribution platform." },
    { exact:  "IR_gbd",               description: "Impact global browser data — stores browser information for Impact's affiliate and partnership conversion tracking." },
    { prefix: "IR_",                   description: "Impact affiliate tracking cookie — used by Impact's partnership platform to attribute conversions to affiliate partners." },
    // Cloudflare
    { exact:  "_cfuvid",              description: "Cloudflare rate limiting cookie — identifies users to apply per-user rate limiting for specific requests. Session cookie." },
    // Mountain DSP
    { exact:  "guid",                  description: "Advertising network user ID — stores a persistent unique identifier for ad targeting and frequency capping across the ad network." },
    { exact:  "tt",                    description: "Advertising pixel tracker — used to track ad impressions and measure campaign performance." },
    // HubSpot
    { exact:  "hubspotutk",             description: "HubSpot visitor token — tracks a visitor's identity across visits and form submissions. Expires after 13 months." },
    { exact:  "__hstc",                 description: "HubSpot tracking cookie — stores subdomain, initial referrer, first and last visit timestamps. Expires after 13 months." },
    { exact:  "__hssc",                 description: "HubSpot session cookie — tracks session number and session start time within a visit." },
    { exact:  "__hssrc",                description: "HubSpot source cookie — set when a browser opens a new tab; used to determine if the visitor is a new session." },
    // LinkedIn
    { exact:  "li_sugr",                description: "LinkedIn user identification cookie — probabilistically matches visitors to LinkedIn profiles for ad targeting." },
    { exact:  "UserMatchHistory",       description: "LinkedIn ad retargeting cookie — enables retargeting of visitors who have seen a LinkedIn ad. Expires after 1 month." },
    { exact:  "lidc",                   description: "LinkedIn data centre routing cookie — selects a data centre for subsequent requests. Expires after 24 hours." },
    { exact:  "bcookie",                description: "LinkedIn browser ID cookie — identifies a browser instance for LinkedIn features. Expires after 1 year." },
    { exact:  "bscookie",               description: "LinkedIn secure browser ID — same purpose as bcookie but set with Secure flag. Expires after 1 year." },
    { exact:  "li_gc",                  description: "LinkedIn consent cookie — stores the visitor's consent choice for LinkedIn cookies." },
    { exact:  "ar_debug",              description: "LinkedIn Ads debug cookie — used by LinkedIn Insight Tag to debug ad conversion tracking. Session cookie." },
    { exact:  "AnalyticsSyncHistory",  description: "LinkedIn analytics sync history — records the last time LinkedIn analytics data was synchronised with visitor activity. Expires after 1 month." },
    { exact:  "li_fat_id_s",           description: "LinkedIn first-party ad tracking ID (server-side) — server-set variant of li_fat_id used to attribute conversions to LinkedIn ad campaigns in environments where third-party cookies are restricted." },
    // Microsoft Clarity
    { exact:  "_clck",                  description: "Microsoft Clarity user ID — persists the Clarity user ID and preferences. Expires after 1 year." },
    { exact:  "_clsk",                  description: "Microsoft Clarity session key — connects multiple page views within a single session. Expires after 24 hours." },
    { exact:  "CLID",                   description: "Microsoft Clarity client ID — stores a unique visitor identifier used for heatmaps and session replay. Expires after 1 year." },
    // TikTok
    { exact:  "_ttp",                   description: "TikTok Pixel tracking ID — stores a visitor's browser ID for ad performance measurement. Expires after 13 months." },
    // Twitter / X
    { exact:  "muc_ads",                description: "Twitter/X ad measurement cookie — measures ad performance for logged-out users. Expires after 2 years." },
    { exact:  "personalization_id",     description: "Twitter/X personalisation cookie — links activity on the website to the Twitter/X platform for ad targeting. Expires after 2 years." },
    { exact:  "ct0",                    description: "Twitter/X CSRF and session tracking token — a cross-site request forgery protection token also used to associate browsing activity with a Twitter/X account. Expires after 1 year." },
    { exact:  "twid",                   description: "Twitter/X user ID — stores the authenticated user's Twitter/X ID to maintain sign-in state and enable cross-site personalisation. Expires after 5 years." },
    { prefix: "guest_id",               description: "Twitter/X guest ID — assigns a temporary identifier to anonymous visitors for ad targeting and frequency capping across Twitter/X's ad network partners. Expires after 2 years." },
    // Snapchat Pixel
    { exact:  "_scid",                  description: "Snapchat Pixel click ID — stores a unique visitor identifier for Snapchat ad conversion measurement and audience matching. Expires after 13 months." },
    { exact:  "_sctr",                  description: "Snapchat tracking cookie — stores a timestamp and hashed identifier for Snapchat Pixel's conversion and retargeting measurement. Expires after 13 months." },
    // Pinterest
    { prefix: "_pin_",                  description: "Pinterest tracking cookie — identifies visitors from Pinterest for ad conversion measurement." },
    { prefix: "_pinterest_",            description: "Pinterest session cookie — tracks Pinterest-referred sessions for analytics." },
    // VWO (Visual Website Optimizer)
    { exact:  "_vwo_consent",           description: "VWO consent record — stores the visitor's consent choice for VWO tracking. Expires after 1 year." },
    { exact:  "_vwo_uuid",              description: "VWO visitor ID — a persistent unique identifier assigned to each visitor so VWO can consistently allocate them to the same A/B test variant across sessions. Expires after 1 year." },
    { exact:  "_vwo_uuid_v2",           description: "VWO visitor ID v2 — second-generation persistent visitor identifier used for A/B experiment assignment and cross-session analytics. Replaces _vwo_uuid on newer VWO installations. Expires after 1 year." },
    { exact:  "_vwo_ds",                description: "VWO visitor segment data — stores visitor-level attributes and segment membership that VWO uses to allocate visitors to targeted experiment variants. Typically a session or short-lived cookie." },
    { exact:  "_vwo_sn",                description: "VWO session number — tracks how many sessions the visitor has started, used for session-based experiment targeting and analysis. Session cookie." },
    { exact:  "_vis_opt_test_cookie",   description: "VWO browser test cookie — a temporary cookie that verifies the visitor's browser can accept cookies before VWO initialises its experiments. Expires after 1 day." },
    { exact:  "_vis_opt_out",           description: "VWO opt-out cookie — records that the visitor has opted out of VWO A/B testing and will be excluded from all experiments. Persists for up to 10 years." },
    { exact:  "_vis_opt",              description: "VWO initialisation cookie — set during VWO script initialisation to mark that the VWO tracking library has loaded and is ready to assign visitors to experiments." },
    { prefix: "_vis_opt_exp_",          description: "VWO experiment state cookie — stores the variant this visitor was assigned to in a specific experiment, and tracks whether conversion goals have been achieved." },
    { prefix: "_vwo_",                  description: "VWO analytics cookie — used by Visual Website Optimiser for A/B testing, personalisation and conversion rate optimisation." },
    { prefix: "_vis_opt_",              description: "VWO experiment tracking cookie — stores visitor assignment data and experiment state for Visual Website Optimiser." },
    // Stripe
    { exact:  "__stripe_mid",           description: "Stripe fraud prevention cookie — identifies the browser for fraud detection purposes. Expires after 1 year." },
    { exact:  "__stripe_sid",           description: "Stripe session cookie — short-lived session identifier used during payment flows. Expires after 30 minutes." },
    { prefix: "__stripe_",              description: "Stripe cookie — used for payment security and fraud prevention during checkout." },
    // Cloudflare
    { exact:  "__cf_bm",                description: "Cloudflare bot management cookie — distinguishes human visitors from automated bots. Expires after 30 minutes." },
    { exact:  "cf_clearance",           description: "Cloudflare challenge clearance cookie — proves a visitor has passed a Cloudflare security challenge. Expires after 1 day." },
    { prefix: "__cf",                   description: "Cloudflare security cookie — used for DDoS protection and bot detection." },
    // Google reCAPTCHA
    { exact:  "_GRECAPTCHA",            description: "Google reCAPTCHA risk-analysis cookie — set by reCAPTCHA to tell humans apart from bots and protect forms against spam and abuse. Expires after 6 months." },
    // Klaviyo
    { exact:  "__kla_id",               description: "Klaviyo visitor ID — tracks website visitors for email marketing attribution. Expires after 2 years." },
    // Omnisend
    { exact:  "omnisendSessionID",      description: "Omnisend session cookie — identifies the current visitor session for Omnisend email marketing automation and attribution. Session cookie." },
    // Amplitude
    { prefix: "amplitude_",             description: "Amplitude analytics cookie — stores device ID and session data for product analytics." },
    // Wistia
    { prefix: "_wijs",                  description: "Wistia video analytics cookie — tracks video engagement and viewer behaviour." },
    // Trustpilot
    { prefix: "tp.",                    description: "Trustpilot cookie — used for review widget functionality and fraud prevention." },
    // Criteo
    { exact:  "cto_bundle",             description: "Criteo advertising bundle — stores a hashed visitor identifier used by Criteo's retargeting platform to serve personalised ads across its partner network. Expires after 13 months." },
    { exact:  "cto_tld_test",           description: "Criteo TLD test cookie — a temporary cookie Criteo uses to determine the top-level domain where its tracking cookie can be set. Session cookie." },
    // Taboola
    { exact:  "t_gid",                  description: "Taboola global visitor ID — stores a unique identifier for Taboola's content recommendation and native advertising network. Expires after 13 months." },
    { prefix: "taboola_",               description: "Taboola session cookie — stores session data and visitor state for Taboola's content recommendation and advertising platform." },
    // Outbrain
    { exact:  "obuid",                  description: "Outbrain user ID — stores a unique identifier for Outbrain's native content recommendation and advertising network. Expires after 6 months." },
    // Quora
    { exact:  "_qca",                   description: "Quora Pixel audience cookie — stores a hashed visitor identifier for Quora's conversion tracking and audience targeting. Expires after 13 months." },
    // Pardot / Salesforce Marketing Cloud
    { prefix: "visitor_id",             description: "Pardot visitor tracking cookie — stores a unique visitor ID for Pardot's B2B marketing automation platform to track prospect activity across visits. Expires after 10 years." },
    { prefix: "lpv",                    description: "Pardot page view tracking cookie — records page view activity for Pardot's lead scoring and engagement tracking. Session cookie." },
    { exact:  "pardot",                 description: "Pardot session cookie — maintains the visitor's session within Pardot's marketing automation platform for lead tracking. Session cookie." },
    // Braze
    { prefix: "__braze_",               description: "Braze engagement cookie — stores visitor identifiers and attributes used by Braze's customer engagement platform for targeted messaging and lifecycle campaigns." },
    // Reddit
    { exact:  "reddaid",                description: "Reddit Ads cookie — identifies a visitor for Reddit advertising attribution." },
    { exact:  "reddit_session",         description: "Reddit session cookie — maintains the authenticated session for a signed-in Reddit user. Session cookie." },
    // DoubleClick / Google Ads / account
    { exact:  "IDE",                    description: "DoubleClick ad targeting cookie — identifies a user's browser for ad personalisation and conversion tracking by Google. Expires after 13 months." },
    { exact:  "NID",                    description: "Google ad personalisation cookie — stores a unique ID used to build a profile of the user's interests and show relevant Google ads. Expires after 6 months." },
    { exact:  "DSID",                   description: "Google DoubleClick signed-in user ID — links the browser to a signed-in Google account for ad targeting and frequency capping across Google's ad network. Expires after 14 days." },
    { exact:  "1P_JAR",                 description: "Google ad targeting cookie — collects statistics on site usage and combines information from multiple Google services to display targeted ads. Expires after 1 month." },
    { exact:  "__gads",                 description: "Google Ad Manager publisher cookie — set on the first-party domain to store ad preferences and help Google manage ad frequency capping. Expires after 13 months." },
    { exact:  "__gpi",                  description: "Google Publisher Identity cookie — stores a unique identifier that Google uses to manage ad frequency and improve ad measurement for Google Ad Manager publishers. Expires after 13 months." },
    { exact:  "ANID",                   description: "Google Ads ID cookie — stores a unique advertising identifier used for personalised ad delivery for users outside the EU/EEA. Expires after 13 months." },
    { exact:  "test_cookie",            description: "DoubleClick cookie support test — a short-lived cookie set by Google to verify the browser accepts third-party cookies before serving ads. Session cookie." },
    { exact:  "CONSENT",                description: "Google consent preferences cookie — stores the user's consent choice for Google's cookies and personalised services. Expires after 2 years." },
    { exact:  "SID",                    description: "Google account session cookie — maintains the authenticated session for a signed-in Google account. Expires after 2 years." },
    { exact:  "HSID",                   description: "Google account security cookie — stores an encrypted record of the user's Google account ID to prevent session hijacking. Expires after 2 years." },
    { exact:  "SSID",                   description: "Google account secure session cookie — works with HSID to authenticate signed-in Google users and protect against CSRF attacks. Expires after 2 years." },
    { exact:  "APISID",                 description: "Google API authentication cookie — used to personalise Google Ads on third-party sites for signed-in users. Expires after 2 years." },
    { exact:  "SAPISID",                description: "Google secure API session ID — identifies signed-in Google users via HTTPS for personalised advertising on third-party sites. Expires after 2 years." },
    { exact:  "__Secure-ENID",          description: "Google encrypted account ID — stores an encrypted identifier linking a browser to a signed-in Google account for ad personalisation and security checks. Expires after 13 months." },
    // Microsoft Advertising / Clarity
    { exact:  "MUID",                   description: "Microsoft unique identifier — tracks users across Microsoft sites for advertising. Expires after 1 year." },
    { exact:  "MR",                     description: "Microsoft redirect cookie — tracks ad click redirects for Bing Ads conversion measurement. Expires after 7 days." },
    { exact:  "SRM_B",                  description: "Bing remarketing cookie — identifies visitors for Bing Ads audience targeting and retargeting. Expires after 1 year." },
    { exact:  "ANONCHK",               description: "Microsoft Clarity anonymous check cookie — verifies that cookie-based session tracking is supported in the browser. Session cookie." },
    { exact:  "SM",                     description: "Microsoft Clarity session mapping cookie — links anonymous session data across page views for session replay. Session cookie." },
    { prefix: "_uetsid",               description: "Microsoft UET session cookie — tracks the current browsing session for Bing Ads Universal Event Tracking. Expires after 24 hours." },
    { prefix: "_uetvid",               description: "Microsoft UET visitor cookie — assigns a unique visitor ID for Bing Ads conversion and audience tracking. Expires after 13 months." },
    { exact:  "MSFPC",                 description: "Microsoft First Party Cookie — stores a unique identifier used by Microsoft Advertising to track ad performance and conversion events across Microsoft properties. Expires after 1 year." },
    // Intercom
    { prefix: "intercom-",              description: "Intercom messenger cookie — stores visitor identity and session state for the chat widget." },
    // Crisp
    { prefix: "crisp-client",          description: "Crisp chat session cookie — stores visitor identity and conversation history for Crisp's live chat widget. Expires after 6 months." },
    // Drift
    { prefix: "drift_",                description: "Drift chat cookie — stores visitor identity and conversation state for the Drift live chat and conversational marketing widget." },
    { prefix: "driftt_",               description: "Drift chat cookie — stores visitor identity and conversation state for the Drift live chat widget (alternate prefix)." },
    // Zendesk
    { exact:  "__zlcmid",              description: "Zendesk live chat ID — assigns a unique identifier to a visitor for Zendesk's live chat widget. Expires after 1 year." },
    // Freshworks
    { prefix: "freshworks",            description: "Freshworks cookie — stores visitor identity and session data for Freshdesk or Freshchat customer support and live chat widgets." },
    // Vercel
    { prefix: "_vcrr_",                description: "Vercel edge routing cookie — stores routing metadata so Vercel's edge network consistently routes requests for this visitor to the correct origin. Session cookie." },
    // Pinterest
    { exact:  "_pin_unauth",            description: "Pinterest anonymous tracking cookie — identifies anonymous visitors for ad measurement." },
    // ASP.NET Core
    { prefix: ".AspNetCore.Antiforgery.",         description: "ASP.NET Core anti-forgery token — prevents cross-site request forgery attacks by validating that requests originate from the same site. Session cookie." },
    { prefix: ".AspNetCore.Correlation.",         description: "ASP.NET Core OAuth correlation cookie — links the OAuth/OIDC authorisation request to the callback response to prevent CSRF during the authentication flow. Expires after 15 minutes." },
    { prefix: ".AspNetCore.OpenIdConnect.Nonce.", description: "ASP.NET Core OIDC nonce cookie — stores a one-time value used to validate the ID token returned by the OpenID Connect provider. Expires after 15 minutes." },
    { exact:  ".AspNetCore.Session",              description: "ASP.NET Core session cookie — maintains the server-side session state for the current user. Session cookie." },
    { prefix: ".AspNetCore.Identity.",            description: "ASP.NET Core Identity authentication cookie — maintains the user's authenticated session after login, as managed by ASP.NET Core Identity." },
    { prefix: ".AspNetCore.",                     description: "ASP.NET Core framework cookie — used internally by ASP.NET Core for session management, anti-forgery protection, or authentication flows." },
    // Auth0
    { exact:  "auth0",                description: "Auth0 session cookie — maintains the user's authenticated session within Auth0's identity platform." },
    { exact:  "auth0_compat",         description: "Auth0 session compatibility cookie — a SameSite-compatible version of the Auth0 session cookie for browsers that do not support SameSite=None." },
    { exact:  "_legacy_auth0",        description: "Auth0 legacy session cookie — an older-format session cookie maintained by Auth0 for backwards compatibility with legacy browsers." },
    { exact:  "_legacy_auth0_compat", description: "Auth0 legacy compatibility session cookie — a SameSite-compatible version of the legacy Auth0 session cookie." },
    { exact:  "did",                  description: "Auth0 device ID cookie — stores a unique device identifier used by Auth0's anomaly detection engine to recognise returning devices. Expires after 1 year." },
    { exact:  "did_compat",           description: "Auth0 device ID compatibility cookie — a SameSite-compatible version of the Auth0 device ID cookie for browsers that do not support SameSite=None. Expires after 1 year." },
    { exact:  "auth0_user_lang",      description: "Auth0 user language preference — stores the user's language choice for the Auth0 login and consent pages." },
    { prefix: "_a0_nonce_",           description: "Auth0 OIDC nonce cookie — stores a one-time value used to protect against replay attacks during an Auth0 authentication flow. Session cookie." },
    { prefix: "com.auth0.auth.",      description: "Auth0 transaction cookie — stores the state of an ongoing Auth0 authentication transaction so it can be resumed after the callback redirect. Session cookie." },
    // Microsoft Azure
    { exact:  "ARRAffinity",          description: "Azure Application Request Routing affinity cookie — routes requests from a specific user to the same backend server instance in a load-balanced Azure App Service deployment. Session cookie." },
    { exact:  "ARRAffinitySameSite",  description: "Azure ARR affinity SameSite cookie — a SameSite-compatible version of ARRAffinity for cross-site request routing in Azure App Service. Session cookie." },
    // Common server-side session cookies
    { exact:  "PHPSESSID",             description: "PHP session cookie — maintains a server-side session for the current user. Session cookie." },
    { exact:  "JSESSIONID",            description: "Java session cookie — maintains a server-side session for Java/Spring applications. Session cookie." },
    { exact:  "ASP.NET_SessionId",     description: "ASP.NET session cookie — maintains a server-side session for .NET applications. Session cookie." },
    { exact:  "XSRF-TOKEN",            description: "CSRF protection token — prevents cross-site request forgery attacks. Session cookie." },
    { exact:  "csrf_token",            description: "CSRF protection token — prevents cross-site request forgery attacks. Session cookie." },
    // WordPress
    { prefix: "wordpress_",            description: "WordPress authentication cookie — stores login credentials for authenticated users." },
    { prefix: "wp-settings-",          description: "WordPress user settings cookie — stores interface preferences for logged-in users." },
    { exact:  "wordpress_test_cookie", description: "WordPress cookie check — verifies that cookies are enabled in the visitor's browser." },
    { exact:  "comment_author",        description: "WordPress comment author cookie — remembers the name and email used in comment forms. Expires after 1 year." },
    // Adobe Analytics
    { exact:  "s_vi",                    description: "Adobe Analytics visitor ID — identifies a unique visitor across sessions. Persists for up to 2 years." },
    { exact:  "s_fid",                   description: "Adobe Analytics fallback visitor ID — used when s_vi cannot be set (e.g. in private browsing). Expires after 5 years." },
    { exact:  "s_cc",                    description: "Adobe Analytics cookie check — determines whether cookies are enabled in the visitor's browser. Session cookie." },
    { exact:  "s_sq",                    description: "Adobe Analytics ClickMap cookie — stores information about the previous link clicked by the visitor. Session cookie." },
    { exact:  "s_nr",                    description: "Adobe Analytics return visit cookie — records the timestamp and visit number for new vs returning visitor detection." },
    // Apple
    { exact:  "geo",                     description: "Apple geo-routing cookie — stores the visitor's detected country code to redirect to the correct regional Apple Store. Session cookie." },
    { exact:  "mk_epub",                 description: "Apple marketing attribution cookie — tracks which marketing campaign directed the visitor to Apple.com for campaign performance measurement." },
    // Vimeo
    { exact:  "vuid",                  description: "Vimeo user ID cookie — assigns a unique identifier to a visitor for video analytics and content personalisation. Expires after 2 years." },
    { prefix: "v:a:",                  description: "Vimeo embed authentication cookie — stores a session or authentication token for the Vimeo embedded player, enabling features such as private video playback and cross-session continuity. The suffix identifies the account context." },
    // Matomo / Piwik
    { prefix: "_pk_id",                description: "Matomo visitor ID cookie — stores a unique visitor identifier for open-source analytics. Expires after 13 months." },
    { prefix: "_pk_ses",               description: "Matomo session cookie — identifies whether this is a new or returning session. Expires after 30 minutes." },
    { prefix: "_pk_ref",               description: "Matomo referrer cookie — stores the attribution referral source for the current session. Expires after 6 months." },
    { prefix: "_pk_cvar",              description: "Matomo custom variable cookie — stores visitor-level custom segmentation variables. Expires after 2 years." },
    // Adobe Marketing Cloud
    { prefix: "AMCV_",                 description: "Adobe Marketing Cloud visitor ID — stores a unique visitor identifier for the Adobe Marketing Cloud suite. Expires after 2 years." },
    { prefix: "AMCVS_",                description: "Adobe Marketing Cloud session — identifies the current visitor session within the Adobe Marketing Cloud suite. Session cookie." },
    // Adobe Target / Audience Manager
    { exact:  "mbox",                  description: "Adobe Target session cookie — identifies the current visitor session for A/B testing and content personalisation via Adobe Target. Session cookie." },
    { prefix: "mboxSession",           description: "Adobe Target session ID — stores a session identifier for Adobe Target's A/B testing and personalisation engine. Session cookie." },
    { exact:  "at_check",              description: "Adobe Target cookie support test — a temporary cookie that verifies the visitor's browser accepts cookies before Adobe Target initialises. Session cookie." },
    { exact:  "demdex",                description: "Adobe Audience Manager user ID — stores a unique identifier set by Adobe Audience Manager to recognise visitors across third-party domains for audience segmentation. Expires after 6 months." },
    { exact:  "dpm",                   description: "Adobe Audience Manager DPM cookie — used for data provider matching and audience profile synchronisation within Adobe Audience Manager. Session cookie." },
    // Segment
    { prefix: "ajs_",                  description: "Segment Analytics.js cookie — stores an anonymous user ID and session data for Segment's customer data platform." },
    // Mixpanel
    { prefix: "mp_",                   description: "Mixpanel analytics cookie — stores a distinct visitor ID and event properties for product analytics tracking." },
    // FullStory
    { exact:  "fs_uid",                description: "FullStory user ID — stores a unique identifier for session recording and digital experience analytics. Expires after 1 year." },
    { prefix: "fs_",                   description: "FullStory session cookie — associates page views with a specific session recording in FullStory." },
    // Heap
    { prefix: "_hp2_",                 description: "Heap analytics cookie — tracks user events and interactions automatically for product analytics. Expires after 13 months." },
    { prefix: "_hp2id",                description: "Heap visitor ID — stores a unique visitor identifier for Heap's automatic event capture analytics." },
    // Yandex Metrica
    { prefix: "_ym_",                  description: "Yandex Metrica cookie — stores visitor ID, session data and ad-blocker status for Yandex's web analytics platform." },
    { exact:  "yabs-sid",              description: "Yandex advertising session ID — stores a unique session identifier for Yandex's advertising network to measure ad interactions during a browsing session. Session cookie." },
    // Mouseflow
    { prefix: "mf_",                   description: "Mouseflow session cookie — associates page views and interactions with a specific Mouseflow session recording." },
    // Smartlook
    { prefix: "SL_",                   description: "Smartlook session cookie — stores session data for Smartlook's session recording and event analytics platform." },
    // Lucky Orange
    { exact:  "_lo_uid",               description: "Lucky Orange user ID — assigns a persistent unique identifier to a visitor for heatmaps and session recordings. Expires after 1 year." },
    { exact:  "_lo_v",                 description: "Lucky Orange visit counter — records the number of times a visitor has been to the site. Expires after 1 year." },
    // Chartbeat
    { prefix: "__chartbeat",           description: "Chartbeat analytics cookie — tracks real-time visitor engagement, page performance and content metrics for publishers." },
    { exact:  "cpu_bucket",            description: "Chartbeat performance bucket — segments visitors by device CPU capability for content performance analysis." },
    // Woopra
    { exact:  "wooTracker",            description: "Woopra visitor tracker — stores a unique visitor identifier for Woopra's customer analytics and journey tracking platform." },
    // GitHub
    { exact:  "_octo",                 description: "GitHub analytics cookie — stores a unique visitor ID used for GitHub's internal session and usage analytics. Expires after 1 year." },
    { exact:  "preferred_color_mode",  description: "GitHub colour theme preference — stores the user's chosen colour theme (light, dark, or system) on GitHub. Expires after 1 year." },
    { exact:  "tz",                    description: "GitHub timezone preference — stores the visitor's timezone for displaying localised timestamps on GitHub. Session cookie." },
    { exact:  "color_mode",            description: "GitHub colour mode settings — stores extended colour mode configuration including contrast and light/dark preferences. Expires after 1 year." },
    { exact:  "dotcom_user",           description: "GitHub signed-in username — remembers the last signed-in GitHub username to pre-fill the login form. Expires after 1 year." },
    // Generic first-party preference cookies (set by many platforms)
    { exact:  "timezone",              description: "Timezone preference cookie — stores the visitor's selected or detected timezone for localised date and time display." },
    { exact:  "language",              description: "Language preference cookie — stores the visitor's selected display language for localised content." },
    { exact:  "lang",                  description: "Language preference cookie — stores the visitor's selected display language for localised content." },
    { exact:  "locale",                description: "Locale preference cookie — stores the visitor's language and regional format settings for localised content." },
    { exact:  "region",                description: "Region preference cookie — stores the visitor's selected geographic region for localised content delivery." },
    { exact:  "country",               description: "Country preference cookie — stores the visitor's detected or selected country for localised content and pricing." },
    { exact:  "country_code",          description: "Country code preference cookie — stores the visitor's two-letter country code for localised content delivery." },
    { exact:  "currency",              description: "Currency preference cookie — stores the visitor's selected display currency." },
    { exact:  "market",                description: "Market preference cookie — stores the visitor's selected market or territory for localised content and pricing." },
    { exact:  "geo_country",           description: "Geo-detected country cookie — stores the visitor's country as detected from their IP address for localised content." },
    { exact:  "user_lang",             description: "User language preference cookie — stores the visitor's selected display language." },
    { exact:  "user_locale",           description: "User locale preference cookie — stores the visitor's language and regional format preferences." },
    { exact:  "user_region",           description: "User region preference cookie — stores the visitor's selected geographic region." },
    { exact:  "user_country",          description: "User country preference cookie — stores the visitor's detected or selected country." },
    { exact:  "preferred_language",    description: "Preferred language cookie — stores the visitor's selected display language for localised content." },
    { exact:  "site_language",         description: "Site language preference cookie — stores the visitor's selected website display language." },
    { exact:  "selected_language",     description: "Selected language cookie — stores the visitor's chosen display language." },
    { exact:  "display_currency",      description: "Display currency preference cookie — stores the visitor's selected currency for price display." },
    { exact:  "price_currency",        description: "Price currency preference cookie — stores the visitor's selected currency for price display." },
    { exact:  "dark_mode",             description: "Dark mode preference cookie — stores the visitor's dark or light display mode preference." },
    { exact:  "color_scheme",          description: "Colour scheme preference cookie — stores the visitor's preferred interface colour scheme." },
    { exact:  "theme",                 description: "Theme preference cookie — stores the visitor's selected interface theme." },
    { exact:  "font_size",             description: "Font size preference cookie — stores the visitor's preferred text size setting." },
    { exact:  "sidebar",               description: "Sidebar state cookie — stores whether the visitor has expanded or collapsed the navigation sidebar." },
    // Shopify
    { exact:  "_shopify_s",            description: "Shopify session token — maintains the visitor's authenticated session during storefront browsing and checkout. Session cookie." },
    { exact:  "_shopify_y",            description: "Shopify analytics visitor cookie — assigns a unique identifier to track visits and behaviour across a Shopify storefront for analytics purposes. Expires after 1 year." },
    { exact:  "_y",                    description: "Shopify analytics visitor cookie — assigns a unique identifier to track visits and behaviour across the storefront. Expires after 1 year." },
    { exact:  "_merchant_marketing",   description: "Shopify merchant marketing cookie — stores marketing attribution data used to identify the traffic source that led to a purchase on a Shopify-hosted storefront." },
    { exact:  "_merchant_essential",   description: "Shopify merchant essential cookie — stores data required for core storefront and checkout functionality such as cart state and session continuity." },
    { prefix: "_shopify_essential_",   description: "Shopify essential cookie — stores data required for core Shopify storefront and checkout functionality including cart contents and session state." },
    // Montonio
    { exact:  "mto_pvs",               description: "Montonio page visit session cookie — tracks page views within a session for Montonio's embedded payment and checkout analytics." },
    // OpenAI
    { exact:  "__oaiq_consent",        description: "OpenAI consent preference cookie — stores the visitor's consent choice for OpenAI's advertising pixel integration." },
    { exact:  "__obref",               description: "OpenAI hybrid Pixel/CAPI identity cookie — stores a first-party identifier used for conversion attribution across OpenAI's advertising integration." },
    // Intastellar Analytics
    { exact:  "_ia_v",                 description: "Intastellar Analytics visitor ID — a persistent unique identifier used to recognise returning visitors across sessions. Expires after 2 years." },
    { exact:  "_ia_s",                 description: "Intastellar Analytics session ID — identifies a visitor's current session for event and pageview tracking. Session cookie." },
    { exact:  "_ia_cid",               description: "Intastellar Analytics click-ID cookie — stores ad click IDs (gclid, msclkid, fbclid) and UTM campaign parameters captured on landing for later conversion attribution. Expires after 90 days." },
    { prefix: "_ia_abv_",              description: "Intastellar Analytics A/B test cookie — persists the visitor's assigned variant for a specific page experiment so it stays consistent across pageviews." },
    // Consent management
    { exact:  "IntastellarConsentSolution", description: "Intastellar Consents record — stores the visitor's consent choices for this website. Expires after 3 months." },
    { prefix: "OptanonConsent",        description: "OneTrust consent record — stores the visitor's cookie category consent choices." },
    { exact:  "OptanonAlertBoxClosed", description: "OneTrust banner dismissed flag — records that the visitor has closed the consent banner." },
    { prefix: "CookieConsent",         description: "Cookiebot consent record — stores the visitor's cookie consent choices and expiry." },
    { prefix: "cookieyes",             description: "CookieYes consent record — stores the visitor's consent preferences." },
    { prefix: "cc_cookie",             description: "Cookie Consent record — stores the visitor's cookie category preferences." },
    { prefix: "cmplz_",               description: "Complianz consent cookie — stores the visitor's GDPR consent choices for this website." },
    { prefix: "euconsent",             description: "IAB TCF consent string — stores the encoded vendor consent record under the IAB Transparency & Consent Framework." },
    { prefix: "uc_",                   description: "Usercentrics consent cookie — stores the visitor's consent settings." },
    { exact:  "CookieInformationConsent", description: "Cookie Information consent record — stores the visitor's consent choices, timestamp, website UUID, consent URL, domain, user ID, approved consent categories, and user agent string." },
    { prefix: "GDPR",                    description: "GDPR consent record — stores the visitor's cookie consent choices and timestamps. Used by various consent management platforms as a generic consent storage cookie." },
    { prefix: "_iub_cs-",                description: "iubenda consent cookie — records the visitor's cookie consent choices and the timestamp of each decision as managed by the iubenda consent management platform. Expires after 1 year." },
    { exact:  "didomi_token",            description: "Didomi consent token — stores the visitor's full consent record (accepted vendors and purposes) for the Didomi consent management platform. Expires after 6 months." },
    { prefix: "didomi_",                 description: "Didomi consent cookie — used by the Didomi consent management platform to synchronise and persist the visitor's consent preferences across sessions." },
];

export function describeCookie(name) {
    for (const p of COOKIE_META) {
        if (p.exact  && name === p.exact)           return p.description;
        if (p.prefix && name.startsWith(p.prefix))  return p.description;
    }
    return null;
}

// HubSpot serves EU accounts from "-eu1" hosts, VWO from "r1eu01"-style hosts.
// Neither company is based in the EU, so this says where the data goes first,
// not who the vendor is, and a transfer mechanism is still expected.
const EU_HOSTED_HOSTS = [
    /(^|\.)(js|api|track|forms|cta|app|perf)-eu1\.(hubspot|hs-[a-z]+|hsforms|hscollectedforms|hsadspixel|hsleadflows|hscta|usemessages|hubapi)\.[a-z]+$/,
    /(^|\.)[a-z0-9-]+-eu1\.hubspot(usercontent)?\.[a-z]+$/,
    /(^|\.)r\d+eu\d+\.visualwebsiteoptimizer\.com$/,
];
export const isEuHostedHost = (host) => EU_HOSTED_HOSTS.some((re) => re.test(String(host || "")));

export function classifyHost(hostname) {
    for (const entry of TRACKERS) {
        for (const pattern of entry.domains) {
            if (hostname === pattern || hostname.endsWith("." + pattern)) {
                return {
                    service:     entry.service,
                    category:    entry.category,
                    dataRegion:  DATA_REGIONS[entry.service]  || "non-eu",
                    dataCountry: DATA_COUNTRIES[entry.service] || null,
                };
            }
        }
    }
    return null;
}

// Stored scans keep the classification from when they ran. A host that was
// unclassified then ("third-party") but is in TRACKERS now — e.g.
// cdn.intastellar.eu, Intastellar Consents' CDN — is reclassified on read,
// so existing scans don't need a rescan. Classified hosts are left as stored.
// Catalogue corrections that apply to scans stored before them.
function withCatalogueFacts(t) {
    if (!t) return t;
    const meta = VENDOR_META[t.service];
    const facts = {};
    if (meta?.transferMechanism && !t.transferMechanism) Object.assign(facts, { transferMechanism: meta.transferMechanism, privacyUrl: t.privacyUrl || meta.privacyUrl || null });
    if (DATA_REGIONS[t.service] === "eu" && t.dataRegion !== "eu") facts.dataRegion = "eu";
    if (DATA_COUNTRIES[t.service] && !t.dataCountry) facts.dataCountry = DATA_COUNTRIES[t.service];
    return Object.keys(facts).length ? { ...t, ...facts } : t;
}

export function reclassifyStoredTransfer(t) {
    if (!t?.host) return withCatalogueFacts(t);
    // A host that was filed under Intastellar Consents but has its own entry
    // now (shield.cdn.intastellar.eu → Intastellar Shield) is corrected too.
    const narrower = t.service === "Intastellar Consents" && classifyHost(t.host)?.service !== "Intastellar Consents";
    if (t.category && t.category !== "third-party" && !narrower) return withCatalogueFacts(t);
    const match = classifyHost(t.host);
    if (!match) return withCatalogueFacts(t);
    const meta = VENDOR_META[match.service] || {};
    return {
        ...t,
        service:           match.service,
        category:          match.category,
        bannerCategory:    BANNER_CATEGORY[match.category] || "functional",
        dataRegion:        match.dataRegion,
        dataCountry:       match.dataCountry,
        rdapLookup:        false,
        description:       meta.description       || null,
        privacyUrl:        meta.privacyUrl        || null,
        legalBasis:        meta.legalBasis        || null,
        transferMechanism: meta.transferMechanism || null,
    };
}

// ── RDAP lookup for unknown domains ──────────────────────────────────────────
// Cache persists across warm lambda invocations to avoid redundant lookups.
const rdapCache = new Map();

async function lookupRdap(domainRoot) {
    if (rdapCache.has(domainRoot)) return rdapCache.get(domainRoot);

    try {
        const res = await fetch(`https://rdap.org/domain/${domainRoot}`, {
            signal: AbortSignal.timeout(4000),
            headers: { Accept: "application/rdap+json, application/json" },
        });
        if (!res.ok) { rdapCache.set(domainRoot, null); return null; }

        const data = await res.json();
        let orgName = null;
        let country = null;

        for (const entity of (data.entities || [])) {
            // Prefer registrant, accept technical as fallback
            if (!entity.roles?.some(r => r === "registrant" || r === "technical")) continue;
            for (const field of (entity.vcardArray?.[1] || [])) {
                if ((field[0] === "fn" || field[0] === "org") && !orgName) {
                    orgName = typeof field[3] === "string" ? field[3].trim() : null;
                }
                if (field[0] === "adr" && !country) {
                    // vCard adr value: [poBox, extended, street, locality, region, postal, country]
                    const adr = Array.isArray(field[3]) ? field[3] : [];
                    country = adr[6] || null;
                }
            }
            // Also check nested entities (some registrars nest the org)
            for (const nested of (entity.entities || [])) {
                for (const field of (nested.vcardArray?.[1] || [])) {
                    if ((field[0] === "fn" || field[0] === "org") && !orgName) {
                        orgName = typeof field[3] === "string" ? field[3].trim() : null;
                    }
                }
            }
            if (orgName) break;
        }

        // Discard privacy-redacted placeholders
        if (orgName && /redacted|privacy|protected|proxy|withheld/i.test(orgName)) {
            orgName = null;
        }

        const result = orgName ? { service: orgName, dataCountry: country || null } : null;
        rdapCache.set(domainRoot, result);
        return result;
    } catch {
        rdapCache.set(domainRoot, null);
        return null;
    }
}

// ── Core scan ─────────────────────────────────────────────────────────────────
// Endpoints where the Intastellar Consents banner reports back what happened
// on the page: its network observer (beacon-collector.php), cookie events
// (the dashboard's "observed cookies") and form analytics. The scanner calls
// IntaAcceptAll() on every site it scans (see below), so without this block
// each scan was reported as real visitor activity. The banner ignores
// window.__ICS_SCAN__, so the block has to happen here.
// (Checked 2026-11-03 on intastellar.eu: neither IntaAcceptAll() nor a real
// click on Accept calls collect.php there, so scans don't appear to create
// user_consents_tracking rows on current banner builds — bot records are
// handled by the is_suspected_bot flag in collect.php instead.)
// Blocking the requests doesn't change what the scan sees: IntaAcceptAll()
// still writes the consent cookie locally, so post-consent cookies still load.
// Patterns use Chrome's Network.setBlockedURLs wildcard syntax.
// analytics.intastellarsolutions.com/collect is where the banner's tracker
// reports the stored choice on every page load once the consent cookie exists,
// so a scan's reload after IntaAcceptAll() was recorded as accepted decisions.
export const CONSENT_RECORDING_URLS = [
    "*://www.consentsmanagement.com/api/beacon-collector.php*",
    "*://consentsmanagement.com/api/beacon-collector.php*",
    "*://consents.intastellarsolutions.com/api/v1/cookie-events*",
    "*://analytics.intastellarsolutions.com/form/collect*",
    "*://analytics.intastellarsolutions.com/collect*",
];

// @sparticuz/chromium unpacks its binary to /tmp on executablePath(). Two
// scans starting at once in the same (Fluid-compute) instance would both
// unpack and spawn at the same moment, failing one with "spawn ETXTBSY"
// (the most common scan error in production). Resolve it once per instance.
let chromiumPath = null;
function getChromiumPath() {
    if (!chromiumPath) {
        chromiumPath = chromium.executablePath().catch((err) => { chromiumPath = null; throw err; });
    }
    return chromiumPath;
}

const REJECT_PASS_LATEST_START_MS = 55000;

/**
 * Second visit in a clean session: inspects the banner's first layer, rejects,
 * reloads, and reports what still loads. Never throws, so a failure here can
 * only cost this extra result, not the main scan.
 */
async function scanAfterReject(browser, domain, startMs, host = domain) {
    if (Date.now() - startMs > REJECT_PASS_LATEST_START_MS) return { available: false, reason: "time" };
    let context;
    try {
        context = await browser.createIncognitoBrowserContext();
        const page = await context.newPage();
        const cdp = await page.target().createCDPSession();
        await cdp.send("Network.enable");
        await cdp.send("Network.setBlockedURLs", { urls: CONSENT_RECORDING_URLS });
        const siteRoot = domain.split(".").slice(-2).join(".");
        let hosts = null; // starts recording once the visitor has rejected
        page.on("request", (request) => {
            try {
                const host = new URL(request.url()).hostname;
                if (hosts && host.split(".").slice(-2).join(".") !== siteRoot) hosts.add(host);
            } catch {}
        });
        const visit = () => page.goto(`https://${host}`, { waitUntil: "networkidle2", timeout: 12000 }).catch(() => {});
        await visit();
        const hasBanner = await page.waitForFunction(() => typeof IntaSaveNeccessary === "function", { timeout: 5000 }).then(() => true, () => false);
        if (!hasBanner) return { available: false, reason: "no-banner" };

        const firstLayer = await page.evaluate(() => {
            const visible = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? el : null; };
            const accept = visible(document.querySelector('[onclick*="IntaAcceptAll"]'));
            const reject = visible(document.querySelector('[onclick*="IntaSaveNeccessary"]'));
            const look = (el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return { area: r.width * r.height, background: s.backgroundColor, color: s.color, fontSize: s.fontSize }; };
            return { accept: accept && look(accept), reject: reject && look(reject) };
        });
        hosts = new Set();
        await page.evaluate(() => IntaSaveNeccessary()).catch(() => {});
        await visit();
        await new Promise((r) => setTimeout(r, 1500));
        const bannerShownAgain = await page.evaluate(() => {
            const el = document.querySelector(".intastellarCookieConstents");
            return !!el && el.getBoundingClientRect().height > 0;
        }).catch(() => null);
        const { cookies } = await cdp.send("Network.getAllCookies");
        return {
            available: true,
            firstLayerReject: !!firstLayer.reject,
            rejectAsProminent: !!firstLayer.reject && !!firstLayer.accept
                && firstLayer.reject.area >= firstLayer.accept.area * 0.8
                && firstLayer.reject.fontSize === firstLayer.accept.fontSize,
            bannerShownAgain,
            transfers: [...hosts].map((host) => ({ host, ...(classifyHost(host) || { service: host, category: "third-party" }) })),
            cookies: cookies.map((x) => ({ name: x.name, domain: x.domain, bannerCategory: cookieCategory(x.name) ?? "unclassified", vendor: vendorFromCookieName(x.name) })),
        };
    } catch {
        return { available: false, reason: "failed" };
    } finally {
        if (context) await context.close().catch(() => {});
    }
}

// Identity of a cookie in the browser jar (CDP Network.Cookie).
export function cookieKey(c) {
    return `${c.name}|${c.domain}|${c.path}`;
}

/**
 * The host to load for `domain`. Banner scans arrive without "www."
 * (normalizeBannerDomain strips it), and some sites only answer on www —
 * cht.com.tw doesn't resolve while www.cht.com.tw does — so every visitor's
 * page load scanned a dead name and failed. Null when neither resolves, so
 * the scan fails before launching Chromium at all.
 */
export async function reachableHost(domain, resolve = (h) => lookup(h)) {
    const resolves = (h) => resolve(h).then(() => true, (e) => e?.code !== "ENOTFOUND" && e?.code !== "ENODATA");
    if (await resolves(domain)) return domain;
    if (!domain.startsWith("www.") && await resolves(`www.${domain}`)) return `www.${domain}`;
    return null;
}

export async function scanDomain(domain, { rejectPass: runRejectPass = false, acceptBanner = true } = {}) {
    const startMs = Date.now();
    let browser;
    try {
        const host = await reachableHost(domain);
        if (!host) throw new Error(`net::ERR_NAME_NOT_RESOLVED at https://${domain}`);
        browser = await puppeteer.launch({
            args: chromium.args,
            defaultViewport: chromium.defaultViewport,
            executablePath: await getChromiumPath(),
            headless: chromium.headless,
        });
        const page = await browser.newPage();
        await page.setCacheEnabled(false);

        const cdpClient = await page.target().createCDPSession();
        await cdpClient.send("Network.enable");
        await cdpClient.send("Network.setBlockedURLs", { urls: CONSENT_RECORDING_URLS });

        await page.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, "webdriver",  { get: () => undefined });
            Object.defineProperty(navigator, "plugins",    { get: () => [1, 2, 3, 4, 5] });
            Object.defineProperty(navigator, "languages",  { get: () => ["en-GB", "en-US", "en"] });
            // Signal to the Intastellar Consents banner (and any banner that honours it)
            // that this is an automated cookie scan — banner should suppress itself so all
            // post-consent cookies are visible to the scanner.
            window.__ICS_SCAN__ = true;
        });

        await page.setUserAgent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        );
        await page.setExtraHTTPHeaders({
            "Accept-Language":           "en-GB,en-US;q=0.9,en;q=0.8",
            "Accept":                    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
            "Accept-Encoding":           "gzip, deflate, br",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest":            "document",
            "Sec-Fetch-Mode":            "navigate",
            "Sec-Fetch-Site":            "none",
            "Sec-Fetch-User":            "?1",
        });

        await page.setRequestInterception(true);

        const targetRoot = domain.split(".").slice(-2).join(".");
        const seen = new Map();
        // "pre" until the scanner grants consent (IntaAcceptAll), then "post".
        // Hosts are recorded on first sight, so a host keeps the phase in which
        // it was first contacted. Without Intastellar Consents on the site the
        // scanner never grants consent and everything stays "pre".
        let consentPhase = "pre";

        page.on("request", (req) => {
            try {
                const type = req.resourceType();
                // Abort heavy assets — they cannot set cookies and are the primary
                // cause of OOM crashes on image-heavy sites (Shopify, WooCommerce, etc.)
                if (type === "image" || type === "media" || type === "font") {
                    req.abort().catch(() => {});
                    return;
                }
                const u = new URL(req.url());
                const host = u.hostname;
                const hostRoot = host.split(".").slice(-2).join(".");
                if (hostRoot !== targetRoot && !seen.has(host)) {
                    seen.set(host, {
                        host,
                        resourceType: type,
                        url: req.url().split("?")[0].slice(0, 200),
                        consentPhase,
                    });
                }
            } catch {}
            req.continue().catch(() => {});
        });

        // A navigation timeout is tolerated below (networkidle2 often never
        // settles), but only if the page itself answered. Otherwise the scan
        // would be stored as "completed" with no cookies and no transfers and
        // replace the last good scan in Compliance.
        let documentLoaded = false;
        page.on("response", (resp) => {
            try {
                if (resp.request().isNavigationRequest() && resp.frame() === page.mainFrame() && resp.status() < 400) {
                    documentLoaded = true;
                }
            } catch {}
        });

        try {
            await page.goto(`https://${host}`, { waitUntil: "networkidle2", timeout: 22000 });
        } catch (e) {
            if (!e.message.includes("timeout") && !e.message.includes("Navigation")) throw e;
        }
        if (!documentLoaded) throw new Error(`https://${host} did not load`);

        // If Intastellar Consents is present, call IntaAcceptAll() so GCM v2 signals
        // flip to "granted" and analytics cookies (GA etc.) are actually written.
        // We poll until the function exists (banner JS not yet parsed) or time out.
        // Existence is checked first and the call made separately, so the phase
        // flips to "post" (and the pre-consent cookie jar is snapshotted) before
        // any request IntaAcceptAll() triggers.
        let preConsentCookieKeys = null;
        const clicked = acceptBanner && await new Promise(resolve => {
            const deadline = Date.now() + 5000;
            let busy = false;
            const interval = setInterval(async () => {
                if (busy) return;
                busy = true;
                try {
                    const found = await page.evaluate(() => typeof IntaAcceptAll === "function");
                    if (found) {
                        clearInterval(interval);
                        const { cookies: jar } = await cdpClient.send("Network.getAllCookies");
                        preConsentCookieKeys = new Set(jar.map(cookieKey));
                        consentPhase = "post";
                        await page.evaluate(() => IntaAcceptAll()).catch(() => {});
                        resolve(true);
                        return;
                    }
                } catch {}
                busy = false;
                if (Date.now() >= deadline) { clearInterval(interval); resolve(false); }
            }, 300);
        });

        if (clicked) {
            // GA4 with GCM v2 only writes _ga / _ga_* on a page load where consent is
            // already granted from the start. Reload so GA initialises with the
            // IntastellarConsentSolution cookie already present and sets its cookies.
            try {
                await page.goto(`https://${host}`, { waitUntil: "networkidle2", timeout: 22000 });
            } catch (e) {
                if (!e.message.includes("timeout") && !e.message.includes("Navigation")) throw e;
            }
            // Brief extra wait for any deferred analytics beacons.
            await new Promise(r => setTimeout(r, 2000));
        }

        // ── Subpage crawl ─────────────────────────────────────────────────────
        // Visit a sample of internal pages so cookies only set on subpages are
        // captured (e.g. analytics fired on product pages, checkout entry, etc.)
        const pageOrigin = new URL(page.url()).origin;
        const subpageLinks = await page.evaluate((origin) => {
            const seen = new Set([location.pathname.replace(/\/+$/, "") || "/"]);
            const out  = [];
            for (const a of document.querySelectorAll("a[href]")) {
                try {
                    const url  = new URL(a.href, location.href);
                    if (url.origin !== origin) continue;
                    const path = url.pathname.replace(/\/+$/, "") || "/";
                    if (seen.has(path)) continue;
                    seen.add(path);
                    out.push(url.origin + path);
                    if (out.length >= 20) break;
                } catch {}
            }
            return out;
        }, pageOrigin).catch(() => []);

        const skipSubpath = /\/(login|logout|signup|register|cart|checkout|account|admin|api|auth|oauth|dashboard)\b/i;
        const skipSubext  = /\.(pdf|jpg|jpeg|png|gif|webp|svg|css|js|woff2?|ico|zip|xml|json|mp4|mp3|wav)(\?|$)/i;
        const toVisit = subpageLinks
            .filter(u => !skipSubpath.test(u) && !skipSubext.test(u))
            .slice(0, 4);

        for (const url of toVisit) {
            try {
                await page.goto(url, { waitUntil: "networkidle2", timeout: 12000 });
                await new Promise(r => setTimeout(r, 800));
            } catch {}
        }
        // ─────────────────────────────────────────────────────────────────────

        const { cookies: rawCookies } = await cdpClient.send("Network.getAllCookies");
        const rejectPass = runRejectPass ? await scanAfterReject(browser, domain, startMs, host) : null;
        await browser.close();

        // Classify all observed hosts; collect unrecognised roots for RDAP lookup
        const rawTransfers = [];
        const unknownRoots = new Set();

        for (const [host, info] of seen) {
            const match = classifyHost(host);
            rawTransfers.push({ host, info, match });
            if (!match) unknownRoots.add(host.split(".").slice(-2).join("."));
        }

        // Run RDAP lookups in parallel for all unclassified domain roots
        const rdapResults = new Map();
        await Promise.all(
            [...unknownRoots].map(async root => {
                const result = await lookupRdap(root);
                if (result) rdapResults.set(root, result);
            })
        );

        const transfers = rawTransfers.map(({ host, info, match }) => {
            const root     = host.split(".").slice(-2).join(".");
            const rdap     = !match ? rdapResults.get(root) : null;
            const category = match?.category || "third-party";
            const service  = match?.service || rdap?.service || host;
            const meta     = VENDOR_META[service] || {};
            return {
                host,
                service,
                category,
                bannerCategory:    BANNER_CATEGORY[category] || "functional",
                dataRegion:        match?.dataRegion  || "non-eu",
                dataCountry:       match?.dataCountry || rdap?.dataCountry || null,
                resourceType:      info.resourceType,
                consentPhase:      info.consentPhase,
                rdapLookup:        !match && !!rdap,
                description:       meta.description       || null,
                privacyUrl:        meta.privacyUrl        || null,
                legalBasis:        meta.legalBasis        || null,
                transferMechanism: meta.transferMechanism || null,
            };
        });
        transfers.sort((a, b) => (CATEGORY_ORDER[a.category] ?? 6) - (CATEGORY_ORDER[b.category] ?? 6));

        const cookies = rawCookies.map(c => {
            const cookieRoot    = (c.domain || "").replace(/^\./, "").split(".").slice(-2).join(".");
            const matchedVendor = transfers.find(t => t.host.split(".").slice(-2).join(".") === cookieRoot);
            const bannerCategory = cookieCategory(c.name, matchedVendor?.service) ?? "unclassified";
            return {
                name:        c.name,
                domain:      c.domain,
                path:        c.path,
                httpOnly:    c.httpOnly,
                secure:      c.secure,
                sameSite:    c.sameSite || "None",
                session:     c.expires === -1,
                expires:     c.expires !== -1 ? c.expires : null,
                size:        c.size,
                // Cookies already in the jar when consent was granted are pre-consent;
                // without a consent step every cookie is.
                consentPhase: !preConsentCookieKeys || preConsentCookieKeys.has(cookieKey(c)) ? "pre" : "post",
                bannerCategory,
                vendor:      matchedVendor?.service || vendorFromCookieName(c.name) || null,
                description: describeCookie(c.name) || null,
            };
        });

        return { transfers, cookies, consentGranted: clicked, rejectPass, durationMs: Date.now() - startMs, error: null };
    } catch (err) {
        if (browser) await browser.close().catch(() => {});
        return { transfers: [], cookies: [], durationMs: Date.now() - startMs, error: err.message };
    }
}
