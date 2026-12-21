// Where Intastellar Accounts sends people back with ?token= (after creating
// an account from the login page's "Create an account"), at
// /auth-login/<service> for the product chosen there. Verifies the token
// with Intastellar Accounts, then finishes signing in like the login page.
import "./LoginPage.css";
import { productLogo } from "./productLogos.js";
import AppBackdrop from "./AppBackdrop.js";
import { Icon } from "../Components/ui/icons.js";
import { TRANSLATIONS } from "./loginTranslations.js";
import { useLanguage } from "../i18n/index.js";
import { accountFromToken, completeSignIn, productFromPath, productSlug, readProduct, rememberProduct } from "./completeSignIn.js";

const { useState, useEffect } = React;

export default function AuthLogin() {
    const t = TRANSLATIONS[useLanguage()];
    // /auth-login/<service>: the product the account was created from.
    const [product] = useState(() => productFromPath() || readProduct());
    // Translation key of what went wrong; null while signing in.
    const [error, setError] = useState(null);

    useEffect(() => {
        const token = new URLSearchParams(window.location.search).get("token");
        // The token is a credential: out of the address bar and history.
        window.history.replaceState(window.history.state, "", window.location.pathname);
        if (!token) {
            window.location.replace(`/login/${productSlug(product)}`);
            return;
        }
        rememberProduct(product);
        accountFromToken(token)
            .catch((err) => { err.signInStep = "token"; throw err; })
            .then((account) => completeSignIn(account, product))
            .catch((err) => {
                console.error("Error during login:", err);
                setError(err?.signInStep === "token" ? "linkFailed"
                    : err?.name === "AbortError" ? "signInTimedOut" : "lookupFailed");
            });
    }, []);

    useEffect(() => {
        document.title = (product !== "cmp" && t[`documentTitle_${product}`]) || t.documentTitle;
    }, [t, product]);

    return (
        <main className="int-login">
            <AppBackdrop product={product} />
            <section className="int-login__card" role="dialog" aria-labelledby="int-login-heading">
                <img
                    src={productLogo(product).src}
                    alt={productLogo(product).alt}
                    className="int-login__logo"
                    decoding="async"
                />
                <h1 id="int-login-heading" className="int-login__headline">
                    {error ? t.signIn : t.signingIn}
                </h1>
                {error ? (
                    <>
                        <p className="int-login__error int-login__error--spaced" role="alert">
                            <Icon name="alert-triangle" size={16} />
                            <span>{t[error]}</span>
                        </p>
                        <a href={`/login/${productSlug(product)}`} className="int-login__signin-btn">
                            <span className="int-login__signin-btn-inner">{t.tryAgain}</span>
                        </a>
                    </>
                ) : (
                    <p className="int-login__lede int-login__lede--busy" aria-live="polite">
                        <span className="int-login__signin-spinner int-login__signin-spinner--muted" aria-hidden="true" />
                        {t.checking}
                    </p>
                )}
            </section>
        </main>
    );
}
