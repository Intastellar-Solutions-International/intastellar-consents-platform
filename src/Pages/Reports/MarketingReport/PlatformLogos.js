// Brand marks for the "Ad connections" cards — simplified inline
// reproductions (not the exact vector trademarks) so the card grid reads at
// a glance without depending on external logo assets. Each is a plain
// function component returning an SVG sized to fill its 22x22 slot.

export function GoogleLogo() {
    return (
        <svg viewBox="0 0 48 48" width="22" height="22" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
        </svg>
    );
}

export function GA4Logo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <rect x="3" y="13" width="4.5" height="8" rx="1.6" fill="#F9AB00" />
            <rect x="9.75" y="8" width="4.5" height="13" rx="1.6" fill="#E37400" />
            <rect x="16.5" y="3" width="4.5" height="18" rx="1.6" fill="#F9AB00" />
        </svg>
    );
}

export function SearchConsoleLogo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <circle cx="10" cy="10" r="6.25" fill="none" stroke="#34A853" strokeWidth="2.3" />
            <circle cx="10" cy="10" r="2.6" fill="#4285F4" />
            <line x1="14.6" y1="14.6" x2="20.2" y2="20.2" stroke="#EA4335" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
    );
}

// Meta's mark from Simple Icons (CC0, simpleicons.org), in Meta's blue gradient
export function MetaLogo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <defs>
                <linearGradient id="metaLogoGradient" x1="0" y1="0.5" x2="1" y2="0.5">
                    <stop offset="0%" stopColor="#0064E1" />
                    <stop offset="40%" stopColor="#0064E1" />
                    <stop offset="83%" stopColor="#0073EE" />
                    <stop offset="100%" stopColor="#0082FB" />
                </linearGradient>
            </defs>
            <path fill="url(#metaLogoGradient)" d="M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z" />
        </svg>
    );
}

export function LinkedInLogo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <rect width="24" height="24" rx="4" fill="#0A66C2" />
            <path fill="#fff" d="M7.5 9.5h2.7v8.3H7.5V9.5zm1.35-4.3a1.57 1.57 0 1 1 0 3.14 1.57 1.57 0 0 1 0-3.14zM12 9.5h2.6v1.14h.04c.36-.68 1.24-1.4 2.56-1.4 2.74 0 3.25 1.8 3.25 4.15v4.4h-2.7v-3.9c0-.93-.02-2.13-1.3-2.13-1.3 0-1.5 1.02-1.5 2.06v3.97H12V9.5z" />
        </svg>
    );
}

export function MicrosoftLogo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <rect x="1" y="1" width="10" height="10" fill="#F25022" />
            <rect x="13" y="1" width="10" height="10" fill="#7FBA00" />
            <rect x="1" y="13" width="10" height="10" fill="#00A4EF" />
            <rect x="13" y="13" width="10" height="10" fill="#FFB900" />
        </svg>
    );
}

// OpenAI's bloom/spark mark — simplified geometric approximation in brand green
export function OpenAILogo() {
    return (
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none">
            <path fill="#10a37f" d="M21.6 9.8a5.6 5.6 0 0 0-.48-4.56 5.65 5.65 0 0 0-6.08-2.71A5.6 5.6 0 0 0 10.9.5a5.65 5.65 0 0 0-5.39 3.91A5.6 5.6 0 0 0 1.8 7.08a5.65 5.65 0 0 0 .7 6.57 5.6 5.6 0 0 0 .48 4.56 5.65 5.65 0 0 0 6.08 2.71A5.6 5.6 0 0 0 13.1 23.5a5.65 5.65 0 0 0 5.39-3.91 5.6 5.6 0 0 0 3.71-2.67 5.65 5.65 0 0 0-.7-6.57zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>
        </svg>
    );
}
