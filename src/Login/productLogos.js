// The logo for each product the login page can open (same files the header uses).
import logo from "../Components/Header/logo.svg";
import logoAnalytics from "../Components/Header/logo-analytics.svg";
import logoShield from "../Components/Header/logo-shield.svg";

export const PRODUCT_LOGOS = {
    cmp: { src: logo, alt: "Intastellar Consents" },
    analytics: { src: logoAnalytics, alt: "Intastellar Analytics" },
    shield: { src: logoShield, alt: "Intastellar Shield" },
};

export const productLogo = (product) => PRODUCT_LOGOS[product] || PRODUCT_LOGOS.cmp;
