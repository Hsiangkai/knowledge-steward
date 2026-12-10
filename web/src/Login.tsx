import { useState, type FormEvent } from "react";
import { api } from "./api.ts";

/** Sign-in screen for AUTH=token: exchanges the access token for a session cookie. */
export function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(token.trim());
      onSignedIn();
    } catch (err: any) {
      setError(err.message === "Wrong token" ? "That token isn't right." : err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <img className="login-mark" src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" />
        <h1>Knowledge Steward</h1>
        <p className="muted">Enter the access token configured for this server.</p>
        <label className="field">
          <span>Access token</span>
          <input type="password" autoComplete="current-password" autoFocus value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
        {error && <p className="login-error">{error}</p>}
        <button className="btn primary lg" disabled={!token.trim() || busy}>
          Sign in
        </button>
      </form>
    </div>
  );
}
