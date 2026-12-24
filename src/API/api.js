import { PrimaryHost, LoginHost, ScannerHost, ShieldHost } from "./host";
import Authentication from "../Authentication/Auth";
import { excludeBotsHeader } from "../Functions/botFilter.js";

const API = {
    Login: {
        url: `${LoginHost}/signin/v2/signin`,
    },
    OrganisationData: {
        url: `https://apis.intastellarsolutions.com/getOrganisation.php`,
    },
    SignUp: {
        url: `${LoginHost}/consents/signup/v1/signup`,
    },
    Subscription: {
        url: `${ScannerHost}/api/billing-subscription`,
        method: "GET",
        headers: {
            "Authorization": Authentication.getToken(),
            "Organisation": Authentication.getOrganisation(),
        }
    },
    CreateCheckoutSession: {
        url: `${ScannerHost}/api/billing-checkout`,
        method: "POST",
        headers: {
            "Authorization": Authentication.getToken(),
            "Organisation": Authentication.getOrganisation(),
            "Content-Type": "application/json"
        }
    },
    liveData: {
        url: `//apis.intastellarsolutions.com/analytics/gdpr/livedata`,
        method: "GET",
        headers: {
            "Authorization": Authentication.getToken(),
            "Organisation": Authentication.getOrganisation(),
            "Content-Type": "application/json"
        }
    },
    experiments: {
        getExperiments: {
            url: `${PrimaryHost}/analytics/gdpr/experiements`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        }
    },
    gdpr: {
        getTotalNumber: {
            url: `${PrimaryHost}/analytics/gdpr/getTotalNumber`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getStyle: {
            url: `${PrimaryHost}/analytics/gdpr/getBannerStyle`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getDomainsUrl: {
            url: `${PrimaryHost}/analytics/gdpr/getDomainStatistics`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json",
                "SortOrder": "desc",
                // Getter, not a value: read at request time so the "Exclude
                // suspected bots" toggle applies to every caller of this API.
                get ExcludeBots() { return excludeBotsHeader(); },
            }
        },
        getInteractions: {
            url: `${PrimaryHost}/analytics/gdpr/getInteractions`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json",
                get ExcludeBots() { return excludeBotsHeader(); },
            }
        },
        getInteractionsByCountry: {
            url: `${PrimaryHost}/analytics/gdpr/interactionsByCountry`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        /** Referrer + UTM / marketing query parameters (implement on backend). */
        marketingAttribution: {
            url: `${PrimaryHost}/analytics/gdpr/marketingAttribution`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        /*
         * Daily time-series variant of marketingAttribution. Returns
         * per-day rows grouped by (utm_source, utm_medium, utm_campaign,
         * referrer_host) so the frontend can filter by channel (client-
         * side derivation) without a separate query per channel. See the
         * companion PHP stub in /docs/marketingAttributionTimeseries.md
         * for the expected JSON contract — the frontend tolerates a
         * missing endpoint (404 / non-JSON) by hiding the Line chart.
         */
        marketingAttributionTimeseries: {
            url: `${PrimaryHost}/analytics/gdpr/marketingAttributionTimeseries`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        complianceSnapshot: {
            url: `${PrimaryHost}/cmp/compliance-snapshot.php`,
            method: "GET",
            headers: {
                Authorization: Authentication.getToken(),
                Organisation: Authentication.getOrganisation(),
                "Content-Type": "application/json",
            },
        },
        getDomains: {
            url: `${PrimaryHost}/analytics/gdpr/getDomains`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        compareDomains: {
            url: `${PrimaryHost}/analytics/gdpr/compare`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            },
            body: (domains) => JSON.stringify({ Domains: domains })
        },
        saveBlacklistIp: {
            url: `${PrimaryHost}/analytics/gdpr/black-lists-ip`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            },
            body: (ipAddress) => JSON.stringify({ ipAddress: ipAddress })
        },
        getBlackList: {
            url: `${PrimaryHost}/analytics/gdpr/getBlackList`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getLanguage: {
            url: `${PrimaryHost}/analytics/gdpr/getLanguage`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        generatePDF: {
            url: `${PrimaryHost}/analytics/gdpr/generatePDF`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json",
            }
        },
        reportPdf: {
            url: `${ScannerHost}/api/report-pdf`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "X-User-Email": Authentication.getUserId(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json",
                get ExcludeBots() { return excludeBotsHeader(); },
            }
        },
        exportPDF: {
            url: `${PrimaryHost}/analytics/gdpr/generatePDF`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json",
                "Organisation": Authentication.getOrganisation(),
            }
        },
        getDevices: {
            url: `${PrimaryHost}/analytics/gdpr/getDevices`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getCookies: {
            url: `${PrimaryHost}/analytics/gdpr/cookiesAPI`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        audit: {
            url: `${PrimaryHost}/cmp/audit-report.php`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        observedCookies: {
            url: `${PrimaryHost}/cmp/observed-cookies`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        vendorCompliance: {
            url: `${ScannerHost}/api/vendor-compliance`,
            headers: {
                "Authorization": Authentication.getToken(),
                "X-User-Email": Authentication.getUserId(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        listPreConsentScans: {
            url: `${ScannerHost}/api/pre-consent-scans`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getPreConsentTransfers: {
            url: `${ScannerHost}/api/pre-consent-transfers`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        triggerPreConsentScan: {
            url: `${ScannerHost}/api/pre-consent-scan`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        triggerPublicScan: {
            url: `${ScannerHost}/api/pre-consent-scan-public`,
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            }
        },
        cookieOverrides: {
            get: {
                url: `${ScannerHost}/api/cookie-overrides`,
                method: "GET",
                headers: {
                    "Authorization": Authentication.getToken(),
                    "Organisation": Authentication.getOrganisation(),
                    "Content-Type": "application/json"
                }
            },
            save: {
                url: `${ScannerHost}/api/cookie-overrides`,
                method: "POST",
                headers: {
                    "Authorization": Authentication.getToken(),
                    "Organisation": Authentication.getOrganisation(),
                    "Content-Type": "application/json"
                }
            },
        },
    },
    settings: {
        createUser: {
            url: `${LoginHost}/consents/signup/v1/create-user`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            },
            body: (firstName, lastName, email, password, role, organisation) => JSON.stringify({
                firstName: firstName,
                lastName: lastName,
                email: email,
                password: password,
                role: role,
                organisation: organisation
            })
        },
        getAllOrganisations: {
            url: `${PrimaryHost}/cmp/get-organisation`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        getOrganisation: {
            url: `${PrimaryHost}/analytics/settings/getOrganisation`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        createOrganisation: {
            url: `${PrimaryHost}/analytics/settings/create-organisation`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        updateOrganisation: {
            url: `${PrimaryHost}/analytics/settings/update-organisation`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        deleteOrganisation: {
            url: `${PrimaryHost}/analytics/settings/delete-organisation`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        updateSettings: {
            url: `${PrimaryHost}/analytics/settings/updateSettings`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        addUser: {
            url: `${PrimaryHost}/analytics/settings/add-user`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        getOrgUsers: {
            url: `${PrimaryHost}/analytics/settings/getOrgUsers`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        updateOrgUser: {
            url: `${PrimaryHost}/analytics/settings/update-org-user`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        deleteOrgUser: {
            url: `${PrimaryHost}/analytics/settings/delete-org-user`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        getSettings: {
            url: `${PrimaryHost}/analytics/settings/getOrganisation`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        createSettings: {
            url: `${PrimaryHost}/analytics/settings/create-organisation`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        // Per-domain keys for the consent log API (WordPress plugin). Body: { organisationId, action, … }
        apiKeys: {
            url: `${PrimaryHost}/analytics/settings/api-keys`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "X-User-Email": Authentication.getUserId(),
                "Content-Type": "application/json"
            }
        },
        addDomain: {
            url: `${PrimaryHost}/analytics/settings/add-domain`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "X-User-Email": Authentication.getUserId(),
                "Content-Type": "application/json"
            }
        },
        user: {
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            },
            update: {
                url: `${PrimaryHost}/analytics/settings/user`,
                method: "POST"
            },
            get: {
                url: `${PrimaryHost}/analytics/settings/getUserSettings`,
                method: "POST"
            },
        }
    },
    workspaces: {
        list: {
            url: `${PrimaryHost}/analytics/settings/workspaces/v1/list-workspaces`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        },
        create: {
            url: `${PrimaryHost}/analytics/settings/workspaces/v1/create-workspace`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        update: {
            url: `${PrimaryHost}/analytics/settings/workspaces/v1/update-workspace`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        delete: {
            url: `${PrimaryHost}/analytics/settings/workspaces/v1/delete-workspace`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
    },
    domainVerification: {
        init: {
            url: `${PrimaryHost}/analytics/settings/domain-verification/v1/init`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
        check: {
            url: `${PrimaryHost}/analytics/settings/domain-verification/v1/check`,
            method: "POST",
            headers: {
                "Authorization": Authentication.getToken(),
                "Content-Type": "application/json"
            }
        },
    },
    ferry: {
        getTotalSales: {
            url: `${PrimaryHost}/analytics/ferry/getTotalSales`,
            method: "GET",
            headers: {
                "Authorization": Authentication.getToken(),
                "Organisation": Authentication.getOrganisation(),
                "Content-Type": "application/json"
            }
        }
    },
    github: {
        createIssue: {
            url: "https://api.github.com/repos/Intastellar-Solutions-International/intastellar-consents-platorm/issues",
            method: "POST",
            headers: {
                "Authorization": `Bearer ${process.env.GITHUB_ISSUES_TOKEN}`,
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "Content-Type": "application/json",
            }
        }
    },
    jurisdictionConfig: {
        get: {
            url: `${ScannerHost}/api/jurisdiction-config`,
            method: "GET",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
        },
        save: {
            url: `${ScannerHost}/api/jurisdiction-config`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
        },
    },
    dsr: {
        url: `${ScannerHost}/api/dsr`,
        headers: {
            "Authorization": Authentication.getToken(),
            "Organisation": Authentication.getOrganisation(),
            "X-User-Email": Authentication.getUserId(),
            "Content-Type": "application/json",
        },
    },
    evidence: {
        url: `${ScannerHost}/api/evidence`,
        headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
    },
    // Shield (spam protection) sites and keys — api/shield-sites.js
    shieldSites: {
        url: `${ShieldHost}/api/shield-sites`,
        headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
    },
    shieldPhp: `${ShieldHost}/api/shield-php`,
    legalBasis: {
        url: `${ScannerHost}/api/legal-basis`,
        headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
    },
    platformStats: {
        url: `${ScannerHost}/api/platform-stats`,
        headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
    },
    cookieDiscoveries: {
        get: {
            url: `${ScannerHost}/api/admin-cookie-discoveries`,
            method: "GET",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
        },
        action: {
            url: `${ScannerHost}/api/admin-cookie-discoveries`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "X-User-Email": Authentication.getUserId(), "Content-Type": "application/json" }
        },
    },
    ropa: {
        list: {
            url: `${ScannerHost}/api/ropa`,
            method: "GET",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
        create: {
            url: `${ScannerHost}/api/ropa`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
        autoPopulate: {
            url: `${ScannerHost}/api/ropa?action=auto-populate`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
        update: {
            url: `${ScannerHost}/api/ropa-update`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
        delete: {
            url: `${ScannerHost}/api/ropa-delete`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
        export: {
            url: `${ScannerHost}/api/ropa-export`,
            method: "POST",
            headers: { "Authorization": Authentication.getToken(), "Organisation": Authentication.getOrganisation(), "Content-Type": "application/json" }
        },
    },
};

// The CMP's address segment is /consents/… now (src/Functions/cmpPlatform.js); same API.
API.consents = API.gdpr;
export default API;