import { html, useState, useEffect, useRef } from "../ui.js";
import { navigate } from "../router.js";

const AUTH_ERROR_MESSAGES = {
  oauth_not_configured:
    "Google OAuth credentials are not configured in .env yet. Add GOOGLE_CLIENT_ID to enable Google Sign-In.",
  access_denied: "Google authorization was cancelled. Please try signing in again.",
  invalid_state: "Security state check failed or expired. Please try again.",
  token_exchange_failed: "Google token verification failed. Check your GOOGLE_CLIENT_ID configuration.",
  rate_limited: "Too many authentication attempts. Wait a few minutes and try again.",
};

export function LoginView({ googleClientId, gisNonce, csrfToken, onSuccess }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => {
    const code = new URLSearchParams(location.search).get("auth_error") || "";
    return AUTH_ERROR_MESSAGES[code] || "";
  });
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || "dark");
  const gisRef = useRef(null);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("moodmovie.theme", next);
    } catch {
      // ignore
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = next === "dark" ? "#141414" : "#f7f7f7";
    setTheme(next);
  };

  const getActiveCsrfToken = async () => {
    if (csrfToken) return csrfToken;
    if (window.__APP_CONFIG__?.csrfToken) return window.__APP_CONFIG__.csrfToken;
    const res = await fetch("/api/auth/session");
    const data = await res.json();
    if (data?.csrfToken && window.__APP_CONFIG__) {
      window.__APP_CONFIG__.csrfToken = data.csrfToken;
    }
    return data?.csrfToken || "";
  };

  const submitGisToken = async (credential) => {
    setLoading(true);
    setError("");
    try {
      const token = await getActiveCsrfToken();
      const resp = await fetch("/api/auth/google", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": token,
        },
        body: JSON.stringify({ credential }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setError(data.error || "Google authorization failed.");
        setLoading(false);
        return;
      }
      if (data.csrfToken && window.__APP_CONFIG__) {
        window.__APP_CONFIG__.csrfToken = data.csrfToken;
      }
      onSuccess(data);
    } catch {
      setError("Could not reach the authentication server.");
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!googleClientId || !gisRef.current) return;
    let cancelled = false;

    const initGis = () => {
      if (cancelled || !window.google?.accounts?.id || !gisRef.current) return;
      const activeNonce = gisNonce || window.__APP_CONFIG__?.gisNonce || "";
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        nonce: activeNonce,
        auto_select: true,
        callback: (response) => {
          if (response?.credential) {
            submitGisToken(response.credential);
          }
        },
      });
      gisRef.current.replaceChildren();
      window.google.accounts.id.renderButton(gisRef.current, {
        theme: theme === "dark" ? "outline" : "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        width: 340,
      });
      window.google.accounts.id.prompt();
    };

    if (window.google?.accounts?.id) {
      initGis();
      return () => { cancelled = true; };
    }

    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = initGis;
    document.head.appendChild(script);
    return () => { cancelled = true; };
  }, [googleClientId, theme]);

  return html`
    <div class="login-screen" role="main" aria-labelledby="login-heading">
      <div class="login-backdrop" aria-hidden="true">
        <img src="assets/film/dune-two-still.jpg" alt="" />
      </div>

      <div class="login-topbar">
        <div class="login-brand-lockup" aria-label="MoodMovieBot">
          <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
            <path d="M3.2 16h33.5v16.5a4.2 4.2 0 0 1-4.2 4.2H7.4a4.2 4.2 0 0 1-4.2-4.2z" fill="#ef2334"/>
            <path d="M2.6 8.6 34.8 2.3l1.6 8.4-32.2 6.2Z" fill="#fc4554"/>
            <path d="m8 7.5 4.9-.9 5.8 7.4-4.9.9zm12-2.3 4.9-1 5.8 7.4-4.9.9z" fill="#41171c"/>
            <path d="M16 21.1c0-.7.7-1.1 1.3-.7l8 4.7c.6.4.6 1.2 0 1.6l-8 4.7c-.6.4-1.3 0-1.3-.7z" fill="#fff"/>
          </svg>
          <span>MoodMovie<span class="brand-accent">Bot</span></span>
        </div>
        <button
          type="button"
          class="theme-switch"
          role="switch"
          aria-checked=${String(theme === "dark")}
          aria-label="Switch color theme"
          onClick=${toggleTheme}
        >
          <span class="theme-half theme-day"><svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-sun"></use></svg></span>
          <span class="theme-half theme-night"><svg class="od-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-moon"></use></svg></span>
        </button>
      </div>

      <section class="login-card">
        <div class="login-head">
          <span class="login-eyebrow">Member Access · Google Sign-In</span>
          <h1 class="login-title" id="login-heading">Sign in with Google</h1>
          <p class="login-subtitle">
            Sign in with your Google account to authorize access to the MoodMovieBot dashboard.
          </p>
        </div>

        ${error ? html`<div class="login-error" role="alert">${error}</div>` : null}

        ${googleClientId
          ? html`
              <div class="gis-container" ref=${gisRef}></div>
              ${loading
                ? html`<p class="login-subtitle" style="text-align:center;">Authorizing &amp; entering dashboard…</p>`
                : null}
            `
          : html`<div class="login-error" role="alert">${AUTH_ERROR_MESSAGES.oauth_not_configured}</div>`}

        <button
          type="button"
          class="tone-button"
          style="width:100%;"
          onClick=${() => navigate("/", { replace: true })}
        >
          Continue without signing in
        </button>

        <div class="security-pill-row">
          <span>Google Identity</span>
          <span>HMAC-SHA256 Session</span>
          <button
            type="button"
            class="text-button"
            style="font-size:11px;font-family:var(--typewriter);"
            onClick=${() => document.getElementById("privacy-dialog")?.showModal()}
          >
            Privacy Policy
          </button>
        </div>
      </section>
    </div>
  `;
}
