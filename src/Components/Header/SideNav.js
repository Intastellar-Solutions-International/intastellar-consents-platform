const { useState, useEffect } = React;
const Link = window.ReactRouterDOM.Link;
const useParams = window.ReactRouterDOM.useParams;
import Authentication from "../../Authentication/Auth";
import { lockBodyScroll, unlockBodyScroll } from "../../Functions/bodyScrollLock.js";
import { canAccess } from "../../Functions/tier.js";
import { isNewShell } from "../../Functions/featureFlags.js";
import { t } from "../../i18n/index.js";

export default function SideNav(props) {
    // New shell: every Reports destination (incl. Compliance) is in the rail,
    // so this second sidebar would only repeat it.
    if (isNewShell() && props?.title === "Reports") return null;
    const useLocation = window.ReactRouterDOM.useLocation;
    const location = useLocation();
    const { handle, id } = useParams();
    const [mobileOpen, setMobileOpen] = useState(false);

    useEffect(() => {
        setMobileOpen(false);
    }, [location.pathname]);

    useEffect(() => {
        if (!mobileOpen) return undefined;
        const onKey = (e) => {
            if (e.key === "Escape") setMobileOpen(false);
        };
        window.addEventListener("keydown", onKey);
        lockBodyScroll();
        return () => {
            window.removeEventListener("keydown", onKey);
            unlockBodyScroll();
        };
    }, [mobileOpen]);

    useEffect(() => {
        const mq = window.matchMedia("(min-width: 769px)");
        const onChange = () => {
            if (mq.matches) setMobileOpen(false);
        };
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);

    const closeMobile = () => setMobileOpen(false);

    return <>
        <button
            type="button"
            className="sidebar-mobile-toggle"
            aria-expanded={mobileOpen}
            aria-controls="app-sidebar-nav"
            onClick={() => setMobileOpen((o) => !o)}
        >
            <span className="sidebar-mobile-toggle__bars" aria-hidden>
                <span className="sidebar-mobile-toggle__bar" />
                <span className="sidebar-mobile-toggle__bar" />
                <span className="sidebar-mobile-toggle__bar" />
            </span>
            {/* New shell: the header's menu button opens the main navigation, so this one is named for its section */}
            <span className="sidebar-mobile-toggle__label">{isNewShell() && props?.title ? t(props.title) : t("Menu")}</span>
        </button>

        <div
            className={"sidebar-backdrop" + (mobileOpen ? " sidebar-backdrop--visible" : "")}
            onClick={closeMobile}
            aria-hidden={!mobileOpen}
        />

        <aside
            id="app-sidebar-nav"
            className={"sidebar expand" + (mobileOpen ? " sidebar--open" : "")}
            aria-label={props?.title ? undefined : t("Sidebar navigation")}
        >
            <nav className="collapsed expand" aria-label={props?.title ? t(props.title) : t("Navigation")}>
                <div className="sidebar__top">
                    {props?.title ? <h2 className="sidebar__heading">{props?.title}</h2> : null}
                    <button
                        type="button"
                        className="sidebar-mobile-close"
                        onClick={closeMobile}
                        aria-label={t("Close menu")}
                    >
                        ×
                    </button>
                </div>
                <ul className="sidebar__list">
                {
                    props?.links?.map((link, key) => {
                        if (link.divider) {
                            if (link.requiresTier && !canAccess(link.requiresTier)) return null;
                            return (
                                <li key={key} className="sidebar__group-label" aria-hidden="true">
                                    <span className="sidebar__group-label-text">{t(link.label)}</span>
                                </li>
                            );
                        }

                        if (
                            link?.view?.length &&
                            link.view.indexOf(Authentication.getCurrentOrganisationRole()) === -1
                        ) {
                            return null;
                        }

                        if (link.requiresTier && !canAccess(link.requiresTier)) {
                            return null;
                        }

                        if (link.external) {
                            return (
                                <li key={key} className="sidebar__item">
                                    <a
                                        className="navItems sidebar__link"
                                        href={link.path}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={closeMobile}
                                    >
                                        <span className="hiddenCollapsed">{t(link?.name)} ↗</span>
                                    </a>
                                </li>
                            );
                        }

                        const url = (() => {
                            if (link.path.indexOf("/analytics") === 0) {
                                if (!handle) return link.path;
                                return link.path.replace(/^\/analytics/, `/analytics/${handle}`);
                            }
                            if (link.path.indexOf("reports") === -1) {
                                return link.path;
                            }
                            let p = link.path;
                            if (handle) {
                                p = p.replace(/^\/reports/, `/reports/view/${handle}`);
                            }
                            return "/" + id + p;
                        })();

                        const isActive = location?.pathname === url;
                        const itemClass = "navItems sidebar__link"
                            + (isActive ? " --active" : "")
                            + (link.indent ? " sidebar__link--indent" : "");

                        return (
                            <li key={key} className="sidebar__item">
                                <Link className={itemClass} to={url} onClick={closeMobile}>
                                    {link?.logoSrc
                                        ? <img src={link.logoSrc} alt="" aria-hidden="true" style={{ width: 18, height: 18, objectFit: "contain", flexShrink: 0, verticalAlign: "middle" }} />
                                        : link?.icon
                                            ? <i className={"dashboard-icons " + link?.icon} aria-hidden="true"></i>
                                            : null}{" "}
                                    <span className="hiddenCollapsed">{t(link?.name)}</span>
                                </Link>
                            </li>
                        );
                    })
                }
                </ul>
            </nav>
        </aside>
    </>
}